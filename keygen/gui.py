"""Tkinter GUI: live 2D preview + 3D render + export.

    python -m keygen gui

Left: controls.  Right: 2D drawing of the design (base + relief) which updates
as you type.  "3D preview" renders a PNG with the built-in software renderer.
"""

from __future__ import annotations

import os
import queue
import threading
import tkinter as tk
from tkinter import colorchooser, filedialog, messagebox, ttk
from tkinter.scrolledtext import ScrolledText

from . import icons
from .geom import iter_polygons
from .model import ICON_SIDES, Config, build, icon_slots
from .pipeline import render
from .text import list_fonts, resolve_font

BG = "#12141a"
PANEL = "#1b1e26"
FG = "#e6e9f0"
ACCENT = "#4f9dff"


class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("keygen — keychain generator")
        self.geometry("1280x760")
        self.configure(bg=BG)
        self.minsize(1024, 640)

        self.cfg = Config()
        self._job = None
        self._build = None
        self._q: queue.Queue = queue.Queue()
        self._fonts = list_fonts()
        self._vars: dict[str, tk.Variable] = {}
        self._scale = 6.0
        self._offset = (0.0, 0.0)

        self._make_style()
        self._make_layout()
        self._load_from_cfg()
        self.after(50, self._rebuild)
        self.after(80, self._poll_queue)
        self.bind("<Command-s>", lambda e: self.export())
        self.bind("<Control-s>", lambda e: self.export())

    # ------------------------------------------------------------------ UI
    def _make_style(self):
        st = ttk.Style(self)
        try:
            st.theme_use("clam")
        except tk.TclError:
            pass
        st.configure(".", background=PANEL, foreground=FG, fieldbackground="#252a35")
        st.configure("TLabel", background=PANEL, foreground=FG)
        st.configure("TFrame", background=PANEL)
        st.configure("TButton", background="#2b3140", foreground=FG, borderwidth=0, padding=6)
        st.map("TButton", background=[("active", "#3a4256")])
        st.configure("Accent.TButton", background=ACCENT, foreground="#08101c")
        st.map("Accent.TButton", background=[("active", "#77b4ff")])
        st.configure("TNotebook", background=PANEL, borderwidth=0)
        st.configure("TNotebook.Tab", background="#232833", foreground=FG, padding=(10, 5))
        st.map("TNotebook.Tab", background=[("selected", "#39414f")])
        st.configure("TCheckbutton", background=PANEL, foreground=FG)
        st.configure("TCombobox", fieldbackground="#252a35", background="#252a35", foreground=FG)
        st.configure("Horizontal.TScale", background=PANEL)
        st.configure("TEntry", fieldbackground="#252a35", foreground=FG, insertcolor=FG)

    def _make_layout(self):
        left = ttk.Frame(self, width=340)
        left.pack(side="left", fill="y")
        left.pack_propagate(False)

        canvas_holder = tk.Frame(self, bg=BG)
        canvas_holder.pack(side="right", fill="both", expand=True)
        self.canvas = tk.Canvas(canvas_holder, bg="#0d0f14", highlightthickness=0)
        self.canvas.pack(fill="both", expand=True)
        self.canvas.bind("<Configure>", lambda e: self._draw_2d())

        bar = tk.Frame(canvas_holder, bg=BG)
        bar.place(relx=1.0, rely=1.0, anchor="se", x=-12, y=-12)
        ttk.Button(bar, text="3D preview", command=self.preview3d).pack(side="left", padx=4)
        ttk.Button(bar, text="Export", style="Accent.TButton", command=self.export).pack(side="left")

        nb = ttk.Notebook(left)
        nb.pack(fill="both", expand=True, padx=8, pady=8)

        self._tab_design(nb)
        self._tab_style(nb)
        self._tab_hardware(nb)

        self.log = ScrolledText(left, height=7, bg="#0f1218", fg="#9fb0c8", bd=0,
                                font=("Menlo", 10), insertbackground=FG)
        self.log.pack(fill="x", padx=8, pady=(0, 8))
        self._log("ready — type text on the left")

    # ---------------------------------------------------------- tab: design
    def _tab_design(self, nb):
        f = ttk.Frame(nb)
        nb.add(f, text="Text")
        r = 0

        ttk.Label(f, text="Text (⏎ = new line)").grid(row=r, column=0, sticky="w", padx=10, pady=(12, 2))
        r += 1
        self.txt = tk.Text(f, height=4, bg="#252a35", fg=FG, insertbackground=FG,
                           bd=0, font=("Menlo", 12), wrap="word")
        self.txt.grid(row=r, column=0, columnspan=2, sticky="ew", padx=10)
        self.txt.bind("<KeyRelease>", self._schedule)
        r += 1

        ttk.Label(f, text="Font").grid(row=r, column=0, sticky="w", padx=10, pady=(10, 0))
        self.font_box = ttk.Combobox(f, values=self._fonts, width=22)
        self.font_box.grid(row=r, column=1, sticky="ew", padx=10, pady=(10, 0))
        self.font_box.bind("<<ComboboxSelected>>", self._schedule)
        self.font_box.bind("<KeyRelease>", self._schedule)
        r += 1

        self._scale_widget(f, r, "Font size (mm)", "size_line1", 3, 30, 0.5)
        r += 1
        self._check(f, r, "Auto-size all lines equally", "size_auto")
        r += 1
        self._scale_widget(f, r, "Line gap (mm)", "line_gap", 0, 6, 0.1)
        r += 1
        self._scale_widget(f, r, "Letter spacing (mm)", "letter_spacing", -2, 6, 0.1)
        r += 1
        self._scale_widget(f, r, "Curve (°)", "curve_deg", -180, 180, 5)
        r += 1
        self._check(f, r, "UPPERCASE", "uppercase")
        r += 1

        ttk.Label(f, text="Icons").grid(row=r, column=0, sticky="nw", padx=10, pady=(10, 0))
        # One combobox per side, mirroring the web app. Four boxes rather than
        # one shape plus a side picker, because the sides are four independent
        # answers and "a heart left and a moon right" is the point.
        self.icon_boxes = {}
        slots = ttk.Frame(f)
        slots.grid(row=r, column=1, sticky="ew", padx=10, pady=(10, 0))
        slots.columnconfigure(1, weight=1)
        values = ["none"] + sorted(icons.ICONS)
        for i, side in enumerate(ICON_SIDES):
            ttk.Label(slots, text=side, width=7).grid(row=i, column=0, sticky="w")
            box = ttk.Combobox(slots, values=values, state="readonly", width=16)
            box.grid(row=i, column=1, sticky="ew", pady=(0 if i == 0 else 2, 0))
            box.bind("<<ComboboxSelected>>", self._schedule)
            self.icon_boxes[side] = box
        r += 1
        self._scale_widget(f, r, "Icon size (mm)", "icon_size", 4, 40, 0.5)
        r += 1
        f.columnconfigure(1, weight=1)

    # ----------------------------------------------------------- tab: style
    def _tab_style(self, nb):
        f = ttk.Frame(nb)
        nb.add(f, text="Style")
        r = 0

        ttk.Label(f, text="Text relief").grid(row=r, column=0, sticky="w", padx=10, pady=(12, 0))
        self.mode_box = ttk.Combobox(f, values=["raised", "engraved", "floating"],
                                     state="readonly", width=18)
        self.mode_box.grid(row=r, column=1, sticky="ew", padx=10, pady=(12, 0))
        self.mode_box.bind("<<ComboboxSelected>>", self._schedule)
        r += 1

        self._scale_widget(f, r, "Plate margin (mm)", "outline", 0.8, 10, 0.1)
        r += 1
        self._scale_widget(f, r, "Plate height (mm)", "base_height", 1.0, 8, 0.1)
        r += 1
        self._scale_widget(f, r, "Relief height (mm)", "raise_height", 0.2, 4, 0.1)
        r += 1
        self._scale_widget(f, r, "Max width (0 = off)", "max_width", 0, 200, 1)
        r += 1
        self._check(f, r, "Inlay colour in engraving", "inlay")
        r += 1

        ttk.Label(f, text="Colours").grid(row=r, column=0, sticky="w", padx=10, pady=(12, 2))
        r += 1
        self._color_row(f, r, "Plate", "base_color")
        r += 1
        self._color_row(f, r, "Text", "text_color")
        r += 1
        self._color_row(f, r, "Icon", "icon_color")
        r += 1
        f.columnconfigure(1, weight=1)

    # -------------------------------------------------------- tab: hardware
    def _tab_hardware(self, nb):
        f = ttk.Frame(nb)
        nb.add(f, text="Hardware")
        r = 0

        self._check(f, r, "Keyring tab", "ring")
        r += 1
        ttk.Label(f, text="Tab style").grid(row=r, column=0, sticky="w", padx=10)
        self.ring_style_box = ttk.Combobox(f, values=["tab", "slot", "hole"], state="readonly", width=16)
        self.ring_style_box.grid(row=r, column=1, sticky="ew", padx=10)
        self.ring_style_box.bind("<<ComboboxSelected>>", self._schedule)
        r += 1
        ttk.Label(f, text="Tab side").grid(row=r, column=0, sticky="w", padx=10)
        self.ring_side_box = ttk.Combobox(f, values=["left", "right", "top"], state="readonly", width=16)
        self.ring_side_box.grid(row=r, column=1, sticky="ew", padx=10)
        self.ring_side_box.bind("<<ComboboxSelected>>", self._schedule)
        r += 1
        self._scale_widget(f, r, "Hole Ø (mm)", "ring_hole", 2, 12, 0.5)
        r += 1
        self._scale_widget(f, r, "Wall (mm)", "ring_wall", 1, 6, 0.5)
        r += 1
        self._check(f, r, "Magnet pockets (underside)", "magnet")
        r += 1
        self._scale_widget(f, r, "Magnet Ø (mm)", "magnet_diameter", 3, 12, 0.5)
        r += 1
        self._scale_widget(f, r, "Magnet depth (mm)", "magnet_depth", 0.5, 4, 0.5)
        r += 1
        ttk.Label(f, text="Magnets").grid(row=r, column=0, sticky="w", padx=10)
        self.magnet_count = ttk.Spinbox(f, from_=1, to=6, width=6,
                                       command=self._schedule)
        self.magnet_count.grid(row=r, column=1, sticky="w", padx=10)
        self.magnet_count.bind("<KeyRelease>", self._schedule)
        r += 1
        self._scale_widget(f, r, "Magnet spacing (mm)", "magnet_spacing", 6, 40, 1)
        r += 1
        f.columnconfigure(1, weight=1)

    # ---------------------------------------------------------- small parts
    def _scale_widget(self, parent, row, label, key, lo, hi, step):
        var = tk.DoubleVar(value=0.0)
        self._vars[key] = var
        ttk.Label(parent, text=label).grid(row=row, column=0, sticky="w", padx=10, pady=2)
        holder = ttk.Frame(parent)
        holder.grid(row=row, column=1, sticky="ew", padx=10)
        val = ttk.Label(holder, text="—", width=6, anchor="e")
        val.pack(side="right")

        def fmt(v, val=val):
            val.configure(text=f"{float(v):g}")

        s = ttk.Scale(holder, from_=lo, to=hi, variable=var, command=lambda v: (fmt(v), self._schedule()))
        s.pack(side="left", fill="x", expand=True)
        var._set_from_cfg = lambda v: (var.set(v), fmt(v))  # type: ignore[attr-defined]
        return var

    def _check(self, parent, row, label, key):
        var = tk.BooleanVar(value=False)
        self._vars[key] = var
        cb = ttk.Checkbutton(parent, text=label, variable=var, command=self._schedule)
        cb.grid(row=row, column=0, columnspan=2, sticky="w", padx=10, pady=3)
        return var

    def _color_row(self, parent, row, label, key):
        var = tk.StringVar(value="#FFFFFF")
        self._vars[key] = var
        ttk.Label(parent, text=label).grid(row=row, column=0, sticky="w", padx=10, pady=2)
        btn = tk.Button(parent, width=10, bd=0, relief="flat", bg=var.get(),
                        command=lambda k=key, v=var, b=None: self._pick(k, v))
        btn.grid(row=row, column=1, sticky="w", padx=10, pady=2)
        var._swatch = btn  # type: ignore[attr-defined]
        var._label = label  # type: ignore[attr-defined]
        return var

    def _pick(self, key, var):
        init = var.get()
        rgb, hexv = colorchooser.askcolor(color=init, title="colour")
        if hexv:
            var.set(hexv.upper())
            var._swatch.configure(bg=hexv)  # type: ignore[attr-defined]
            self._schedule()

    # ------------------------------------------------------- cfg <-> widgets
    def _load_from_cfg(self):
        c = self.cfg
        self.txt.delete("1.0", "end")
        self.txt.insert("1.0", c.text)
        self.font_box.set(c.font)
        for side, box in self.icon_boxes.items():
            box.set(icon_slots(c)[side] or "none")
        self.mode_box.set(c.mode)
        self.ring_style_box.set(c.ring_style)
        self.ring_side_box.set(c.ring_side)
        self.magnet_count.delete(0, "end")
        self.magnet_count.insert(0, str(c.magnet_count))
        for key, var in self._vars.items():
            if not hasattr(c, key):
                continue
            val = getattr(c, key)
            if hasattr(var, "_set_from_cfg"):
                var._set_from_cfg(val)
            else:
                var.set(val)
            if hasattr(var, "_swatch"):
                var._swatch.configure(bg=val)

    def _collect(self) -> Config:
        kw = {}
        for key, var in self._vars.items():
            try:
                kw[key] = var.get()
            except tk.TclError:
                pass
        kw["text"] = self.txt.get("1.0", "end").rstrip("\n")
        kw["font"] = self.font_box.get()
        # Writing the map retires the single-icon fields: leaving `icon` set would
        # let it reseed a side every time the config is read back.
        kw["icons"] = {
            side: ("" if box.get() in ("", "none") else box.get())
            for side, box in self.icon_boxes.items()
        }
        kw["icon"] = "none"
        kw["mode"] = self.mode_box.get()
        kw["ring_style"] = self.ring_style_box.get()
        kw["ring_side"] = self.ring_side_box.get()
        try:
            kw["magnet_count"] = int(self.magnet_count.get())
        except ValueError:
            kw["magnet_count"] = 1
        return self.cfg.update(**kw)

    # --------------------------------------------------------------- build
    def _schedule(self, *_):
        if self._job is not None:
            self.after_cancel(self._job)
        self._job = self.after(280, self._rebuild)

    def _rebuild(self):
        self._job = None
        try:
            cfg = self._collect()
        except tk.TclError:
            return
        self.cfg = cfg
        try:
            b = build(cfg)
        except Exception as exc:
            self._log(f"⚠️  {exc}")
            return
        self._build = b
        info = b.info
        self._log(
            f"{info['plate_w']:g} × {info['plate_h']:g} × {info['max_z']:g} mm  "
            f"·  {info['font']}  ·  {len(b.parts)} parts"
            + ("".join(f"\n   ⚠️  {w}" for w in b.warnings) if b.warnings else "")
        )
        self._draw_2d()

    # ------------------------------------------------------------ 2D canvas
    def _draw_2d(self):
        c = self.canvas
        c.delete("all")
        b = self._build
        if b is None:
            return
        w, h = max(c.winfo_width(), 10), max(c.winfo_height(), 10)
        geom = b.base_2d
        if geom.is_empty:
            return
        minx, miny, maxx, maxy = geom.bounds
        pad = 40
        s = min((w - 2 * pad) / max(maxx - minx, 1e-6), (h - 2 * pad) / max(maxy - miny, 1e-6))
        cx, cy = (minx + maxx) / 2, (miny + maxy) / 2

        def tr(x, y):
            return (w / 2 + (x - cx) * s, h / 2 - (y - cy) * s)

        zs = sorted(b.parts, key=lambda p: p.z1)
        for p in zs:
            fill = p.color
            for poly in iter_polygons(p.shape):
                pts = [coord for xy in poly.exterior.coords for coord in tr(*xy)]
                c.create_polygon(pts, fill=fill, outline="#000000", width=1)
                for hole in poly.interiors:
                    pts = [coord for xy in hole.coords for coord in tr(*xy)]
                    c.create_polygon(pts, fill="#0d0f14", outline="")

        # dimension caption
        c.create_text(
            14, 14, anchor="nw", fill="#8ea0bb", font=("Menlo", 11),
            text=f"{b.info['plate_w']:.1f} × {b.info['plate_h']:.1f} × {b.info['max_z']:.1f} mm"
                 f"   {b.info['font']}   [{b.info['mode']}]",
        )
        # grid hint
        c.create_line(0, h / 2, w, h / 2, fill="#1a1f28")
        c.create_line(w / 2, 0, w / 2, h, fill="#1a1f28")

    # ------------------------------------------------------------- actions
    def preview3d(self):
        from . import render3d

        b = self._build
        if b is None:
            return
        import tempfile

        out = os.path.join(tempfile.gettempdir(), "keygen_preview.png")
        render3d.render_png(
            out,
            [(p.mesh().verts, p.mesh().tris, p.color) for p in b.parts],
            width=1100,
        )
        win = tk.Toplevel(self, bg=BG)
        win.title("3D preview")
        img = tk.PhotoImage(file=out)
        lbl = tk.Label(win, image=img, bd=0, bg=BG)
        lbl.image = img
        lbl.pack()

    def export(self, path: str | None = None):
        if path is None:
            path = filedialog.askdirectory(title="Export keychain to…")
            if not path:
                return
        cfg = self._collect().update(out_dir=path)
        self._log("exporting…")
        self._export_cfg = cfg
        threading.Thread(target=self._export_worker, daemon=True).start()

    def _export_worker(self):
        try:
            res = render(self._export_cfg, verbose=False)
            self._q.put(("ok", res))
        except Exception as exc:  # surfaced in the UI thread
            self._q.put(("err", exc))

    def _poll_queue(self):
        try:
            kind, payload = self._q.get_nowait()
        except queue.Empty:
            self.after(120, self._poll_queue)
            return
        if kind == "ok":
            info = payload["info"]
            self._log(
                f"✅ exported {info['plate_w']:g} × {info['plate_h']:g} mm to "
                f"{os.path.dirname(payload['files'][0])}\n   "
                + "\n   ".join(os.path.basename(f) for f in payload["files"])
            )
        else:
            self._log(f"❌ export failed: {payload}")
            messagebox.showerror("export failed", str(payload))
        self.after(120, self._poll_queue)

    def _log(self, msg: str):
        self.log.delete("1.0", "end")
        self.log.insert("end", msg)


def run():
    app = App()
    app.mainloop()
