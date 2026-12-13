import * as clipper from '../libs/clipper.js';
import { nozzleEstimate } from './nozzle.js';

// Vite bundles the UMD library as CommonJS. In dev it sets the global itself.
self.ClipperLib ??= clipper.default;

self.onmessage = ({ data }) => self.postMessage(nozzleEstimate(data));
