import { flushSync, mount } from 'svelte';
import Editor from './Editor.svelte';

export function mountEditor(actions: {
  resize: (id: string, value: number, dragging: boolean) => void;
  setFont: (name: string) => void;
  setColor: (role: string, hex: string) => void;
  setIconText: (emoji: string) => void;
}) {
  mount(Editor, { target: document.getElementById('editor')!, props: { actions } });
  flushSync();
}
