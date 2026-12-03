// Copia a public/ lo que la detección en vivo necesita en el navegador: el motor ONNX (WebAssembly)
// y los dos modelos (el detector en vivo es una copia a 320 px, más ligera). Se ejecuta solo antes de `npm run dev` y `npm run build` (ver package.json).
// Los archivos copiados no se suben a git: salen de node_modules y de api/_modelo/.
import { cpSync, mkdirSync } from 'node:fs';

const ort = 'node_modules/onnxruntime-web/dist/';
mkdirSync('public/ort', { recursive: true });
for (const f of [
	'ort.wasm.min.js',
	'ort-wasm-simd-threaded.mjs',
	'ort-wasm-simd-threaded.wasm',
]) {
	cpSync(ort + f, 'public/ort/' + f);
}
mkdirSync('public/modelos', { recursive: true });
cpSync('modelos_vivo/deteccion_vivo.onnx', 'public/modelos/deteccion_vivo.onnx');
cpSync('api/_modelo/best.onnx', 'public/modelos/clasificador.onnx');
cpSync('api/_modelo/modelo.json', 'public/modelos/modelo.json');
process.stdout.write(
	'Detección en vivo: archivos copiados a public/ort y public/modelos' + '\n',
);
