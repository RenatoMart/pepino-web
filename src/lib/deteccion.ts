/**
 * Matemática de la detección en vivo. Es la misma de api/_nucleo.py (detectar, probabilidades),
 * escrita sin depender del navegador para poder probarla con Node.
 */

export const NUM_CANDIDATAS = 8400; // 80² + 40² + 20² celdas del detector a 640 px

export type Caja = {
	/** Esquinas entre 0 y 1 respecto de la imagen original. */
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	confianza: number;
	/** 0 = maduro, 1 = sobremaduro (orden de modelo.json). */
	clase: number;
};

/** Escala y márgenes negros con que se ajusta una imagen w × h a lado × lado sin deformarla. */
export function ajuste(w: number, h: number, lado: number) {
	const e = Math.min(lado / h, lado / w);
	return { e, ox: (lado - w * e) / 2, oy: (lado - h * e) / 2 };
}

/** Píxeles RGBA (lado × lado) → tensor (1, 3, lado, lado) con valores entre 0 y 1. */
export function aTensor(rgba: Uint8ClampedArray | Uint8Array, lado: number) {
	const n = lado * lado;
	const salida = new Float32Array(3 * n);
	for (let i = 0; i < n; i++) {
		salida[i] = rgba[4 * i] / 255;
		salida[n + i] = rgba[4 * i + 1] / 255;
		salida[2 * n + i] = rgba[4 * i + 2] / 255;
	}
	return salida;
}

/**
 * Salida del detector, forma (1, 4 + clases, 8400): cx, cy, ancho, alto y un puntaje por clase.
 * Devuelve la caja de mayor confianza (con NMS, la que sobrevive primero es siempre la de mayor puntaje)
 * o null si ninguna llega a la confianza mínima. w y h son las medidas de la imagen original.
 */
export function mejorCaja(
	salida: Float32Array,
	clases: number,
	w: number,
	h: number,
	lado: number,
	confMinima: number,
): Caja | null {
	const n = NUM_CANDIDATAS;
	let mejor = -1;
	let puntaje = confMinima;
	for (let i = 0; i < n; i++) {
		let p = 0;
		for (let c = 0; c < clases; c++) p = Math.max(p, salida[(4 + c) * n + i]);
		if (p >= puntaje) {
			puntaje = p;
			mejor = i;
		}
	}
	if (mejor < 0) return null;
	const cx = salida[mejor];
	const cy = salida[n + mejor];
	const bw = salida[2 * n + mejor];
	const bh = salida[3 * n + mejor];
	let clase = 0;
	for (let c = 1; c < clases; c++) {
		if (salida[(4 + c) * n + mejor] > salida[(4 + clase) * n + mejor])
			clase = c;
	}
	const { e, ox, oy } = ajuste(w, h, lado);
	return {
		x0: Math.max(0, (cx - bw / 2 - ox) / (w * e)),
		y0: Math.max(0, (cy - bh / 2 - oy) / (h * e)),
		x1: Math.min(1, (cx + bw / 2 - ox) / (w * e)),
		y1: Math.min(1, (cy + bh / 2 - oy) / (h * e)),
		confianza: puntaje,
		clase,
	};
}

/** Salida del clasificador → probabilidades que suman 1 (aplica softmax si hace falta). */
export function probabilidades(salida: Float32Array): number[] {
	const v = Array.from(salida, x => Number(x));
	const suma = v.reduce((a, b) => a + b, 0);
	if (Math.abs(suma - 1) <= 1e-3) return v;
	const m = Math.max(...v);
	const ex = v.map(x => Math.exp(x - m));
	const t = ex.reduce((a, b) => a + b, 0);
	return ex.map(x => x / t);
}
