'use client';
/* eslint-disable no-unused-vars, react-hooks/set-state-in-effect */

import type * as Ort from 'onnxruntime-web';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ajuste, aTensor, mejorCaja, probabilidades } from '../lib/deteccion';

type Props = {
	/** Se llama con la foto capturada (se analiza con el servidor, como una foto normal). */
	onFoto: (archivo: File) => void;
	onCerrar: () => void;
	onError: (mensaje: string) => void;
};

type Config = {
	clases: string[];
	imgsz: number;
	umbral_duda: number;
	deteccion: { clases: string[]; imgsz: number; conf_minima: number };
};

type Motor = {
	ort: typeof Ort;
	det: Ort.InferenceSession;
	cls: Ort.InferenceSession;
	cfg: Config;
};

/** Lo que se dibuja sobre el video en cada momento (valores ya suavizados). */
type Vista = {
	x0: number;
	y0: number;
	x1: number;
	y1: number;
	pSobre: number;
	confianza: number;
	maduro: boolean;
	dudoso: boolean;
};

const MENSAJES: Record<string, string> = {
	NotAllowedError:
		'No diste permiso para usar la cámara. Actívalo en el navegador o sube una foto desde la galería.',
	NotFoundError: 'Este equipo no tiene cámara. Sube una foto desde la galería.',
	NotReadableError:
		'La cámara está en uso por otra aplicación. Ciérrala e inténtalo de nuevo.',
};

const ETIQUETA =
	'bg-tinta/85 absolute top-0 left-0 px-2 py-0.5 text-sm font-semibold whitespace-nowrap text-white';
const SUAVIZADO = 0.5; // peso del cuadro nuevo frente al promedio anterior (evita que la caja tiemble)
const CUADROS_SIN_PEPINO = 3; // cuadros seguidos sin caja antes de borrarla
const pct = (v: number) => `${Math.round(v * 100)} %`;

// El motor ONNX (WebAssembly) y los modelos se cargan una sola vez por visita.
let promesaMotor: Promise<Motor> | null = null;

function cargarScriptOrt(): Promise<typeof Ort> {
	return new Promise((ok, fallo) => {
		const w = window as unknown as { ort?: typeof Ort };
		if (w.ort) return ok(w.ort);
		const s = document.createElement('script');
		s.src = '/ort/ort.wasm.min.js';
		s.onload = () => (w.ort ? ok(w.ort) : fallo(new Error('sin motor')));
		s.onerror = () =>
			fallo(new Error('No se pudo cargar el motor del modelo.'));
		document.head.append(s);
	});
}

function cargarMotor(): Promise<Motor> {
	promesaMotor ??= (async () => {
		const ort = await cargarScriptOrt();
		ort.env.wasm.wasmPaths = '/ort/';
		// Sin aislamiento entre orígenes el navegador no permite varios hilos.
		ort.env.wasm.numThreads = crossOriginIsolated
			? Math.min(4, navigator.hardwareConcurrency || 1)
			: 1;
		const opciones = { executionProviders: ['wasm'] };
		const [cfg, det, cls] = await Promise.all([
			fetch('/modelos/modelo.json').then(r => r.json() as Promise<Config>),
			ort.InferenceSession.create('/modelos/deteccion.onnx', opciones),
			ort.InferenceSession.create('/modelos/clasificador.onnx', opciones),
		]);
		return { ort, det, cls, cfg };
	})().catch(e => {
		promesaMotor = null; // permite reintentar
		throw e;
	});
	return promesaMotor;
}

/** Dibuja el cuadro del video en un cuadrado lado × lado con bordes negros (igual que el back) y devuelve sus píxeles. */
function cuadro(
	v: HTMLVideoElement,
	ctx: CanvasRenderingContext2D,
	lado: number,
) {
	const { e, ox, oy } = ajuste(v.videoWidth, v.videoHeight, lado);
	ctx.fillStyle = '#000';
	ctx.fillRect(0, 0, lado, lado);
	ctx.drawImage(v, ox, oy, v.videoWidth * e, v.videoHeight * e);
	return ctx.getImageData(0, 0, lado, lado).data;
}

function lienzo(lado: number) {
	const c = document.createElement('canvas');
	c.width = c.height = lado;
	return c.getContext('2d', { willReadFrequently: true })!;
}

/** Detección en tiempo real: los dos modelos corren en el navegador sobre cada cuadro de la cámara. */
export default function Vivo({ onFoto, onCerrar, onError }: Props) {
	const video = useRef<HTMLVideoElement>(null);
	const marco = useRef<HTMLDivElement>(null);
	const flujo = useRef<MediaStream | null>(null);
	const [camaraLista, setCamaraLista] = useState(false);
	const [motor, setMotor] = useState<Motor | null>(null);
	const [lado, setLado] = useState<'environment' | 'user'>('environment');
	const [vista, setVista] = useState<Vista | null>(null);
	const [fps, setFps] = useState(0);
	const [medidas, setMedidas] = useState({ cw: 0, ch: 0, vw: 0, vh: 0 });

	const detener = useCallback(() => {
		flujo.current?.getTracks().forEach(t => t.stop());
		flujo.current = null;
	}, []);

	// Motor y modelos
	useEffect(() => {
		let activo = true;
		cargarMotor()
			.then(m => activo && setMotor(m))
			.catch(
				() =>
					activo &&
					onError(
						'No se pudieron cargar los modelos. Revisa tu conexión o sube una foto desde la galería.',
					),
			);
		return () => {
			activo = false;
		};
	}, [onError]);

	// Cámara
	useEffect(() => {
		let activo = true;
		setCamaraLista(false);
		(async () => {
			try {
				const f = await navigator.mediaDevices.getUserMedia({
					video: {
						facingMode: { ideal: lado },
						width: { ideal: 1280 },
						height: { ideal: 720 },
					},
					audio: false,
				});
				if (!activo) {
					f.getTracks().forEach(t => t.stop());
					return;
				}
				detener();
				flujo.current = f;
				if (video.current) {
					video.current.srcObject = f;
					await video.current.play().catch(() => {});
				}
				setCamaraLista(true);
			} catch (e) {
				const nombre = e instanceof DOMException ? e.name : '';
				onError(
					MENSAJES[nombre] ??
						'No se pudo abrir la cámara. Sube una foto desde la galería.',
				);
			}
		})();
		return () => {
			activo = false;
			detener();
		};
	}, [lado, detener, onError]);

	// Tamaño del recuadro y del video, para colocar la caja sobre la imagen visible
	useEffect(() => {
		const m = marco.current;
		const v = video.current;
		if (!m || !v) return;
		const medir = () =>
			setMedidas({
				cw: m.clientWidth,
				ch: m.clientHeight,
				vw: v.videoWidth,
				vh: v.videoHeight,
			});
		const obs = new ResizeObserver(medir);
		obs.observe(m);
		v.addEventListener('loadedmetadata', medir);
		v.addEventListener('resize', medir);
		return () => {
			obs.disconnect();
			v.removeEventListener('loadedmetadata', medir);
			v.removeEventListener('resize', medir);
		};
	}, []);

	// Bucle: un cuadro tras otro, sin acumular trabajo (el siguiente empieza cuando termina el anterior)
	useEffect(() => {
		if (!motor || !camaraLista) return;
		const { ort, det, cls, cfg } = motor;
		const ld = cfg.deteccion.imgsz;
		const lc = cfg.imgsz;
		const ctxDet = lienzo(ld);
		const ctxCls = lienzo(lc);
		const iSobre = cfg.clases.indexOf('SOBREMADUROS');
		let activo = true;
		let suave: {
			x0: number;
			y0: number;
			x1: number;
			y1: number;
			pSobre: number;
			discrepa: number;
		} | null = null;
		let sinPepino = 0;
		let fpsMedio = 0;

		const mezclar = (a: number, b: number) => a + SUAVIZADO * (b - a);

		(async () => {
			while (activo) {
				const t0 = performance.now();
				const v = video.current;
				if (v && v.videoWidth && v.readyState >= 2) {
					const w = v.videoWidth;
					const h = v.videoHeight;
					const salDet = (
						await det.run({
							[det.inputNames[0]]: new ort.Tensor(
								'float32',
								aTensor(cuadro(v, ctxDet, ld), ld),
								[1, 3, ld, ld],
							),
						})
					)[det.outputNames[0]];
					const caja = mejorCaja(
						salDet.data as Float32Array,
						cfg.deteccion.clases.length,
						w,
						h,
						ld,
						cfg.deteccion.conf_minima,
					);
					if (!activo) break;
					if (caja) {
						sinPepino = 0;
						const salCls = (
							await cls.run({
								[cls.inputNames[0]]: new ort.Tensor(
									'float32',
									aTensor(cuadro(v, ctxCls, lc), lc),
									[1, 3, lc, lc],
								),
							})
						)[cls.outputNames[0]];
						const p = probabilidades(salCls.data as Float32Array);
						const kCls = p[iSobre] >= 0.5 ? iSobre : 1 - iSobre;
						const discrepa =
							cfg.deteccion.clases[caja.clase] !== cfg.clases[kCls] ? 1 : 0;
						suave = suave
							? {
									x0: mezclar(suave.x0, caja.x0),
									y0: mezclar(suave.y0, caja.y0),
									x1: mezclar(suave.x1, caja.x1),
									y1: mezclar(suave.y1, caja.y1),
									pSobre: mezclar(suave.pSobre, p[iSobre]),
									discrepa: mezclar(suave.discrepa, discrepa),
								}
							: { ...caja, pSobre: p[iSobre], discrepa };
					} else if (++sinPepino >= CUADROS_SIN_PEPINO) {
						suave = null;
					}
					if (!activo) break;
					if (suave) {
						const maduro = suave.pSobre < 0.5;
						const confianza = maduro ? 1 - suave.pSobre : suave.pSobre;
						setVista({
							x0: suave.x0,
							y0: suave.y0,
							x1: suave.x1,
							y1: suave.y1,
							pSobre: suave.pSobre,
							confianza,
							maduro,
							dudoso: confianza < cfg.umbral_duda || suave.discrepa > 0.5,
						});
					} else {
						setVista(null);
					}
				}
				const ahora = 1000 / Math.max(1, performance.now() - t0);
				fpsMedio = fpsMedio ? fpsMedio * 0.8 + ahora * 0.2 : ahora;
				setFps(fpsMedio);
				await new Promise(r => setTimeout(r, 0)); // deja respirar al navegador
			}
		})().catch(
			() => activo && onError('La detección en vivo se detuvo por un error.'),
		);

		return () => {
			activo = false;
		};
	}, [motor, camaraLista, onError]);

	useEffect(() => {
		const tecla = (e: KeyboardEvent) => e.key === 'Escape' && onCerrar();
		addEventListener('keydown', tecla);
		const previo = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
		return () => {
			removeEventListener('keydown', tecla);
			document.body.style.overflow = previo;
		};
	}, [onCerrar]);

	const capturar = () => {
		const v = video.current;
		if (!v || !v.videoWidth) return;
		const c = document.createElement('canvas');
		c.width = v.videoWidth;
		c.height = v.videoHeight;
		c.getContext('2d')?.drawImage(v, 0, 0);
		c.toBlob(
			blob => {
				if (!blob)
					return onError('No se pudo guardar la foto. Inténtalo de nuevo.');
				detener();
				onFoto(new File([blob], 'foto-en-vivo.jpg', { type: 'image/jpeg' }));
			},
			'image/jpeg',
			0.92,
		);
	};

	// Zona que ocupa realmente la imagen dentro del recuadro (el video usa object-contain)
	const { cw, ch, vw, vh } = medidas;
	const esc = vw && vh ? Math.min(cw / vw, ch / vh) : 0;
	const zona = {
		left: (cw - vw * esc) / 2,
		top: (ch - vh * esc) / 2,
		width: vw * esc,
		height: vh * esc,
	};
	const listo = !!motor && camaraLista;
	const mensaje = !motor
		? 'Cargando los modelos… (la primera vez baja unos 17 MB)'
		: !camaraLista
			? 'Abriendo la cámara…'
			: vista
				? `En vivo · ${Math.round(fps)} cuadros por segundo`
				: 'Apunta al pepino para que ocupe buena parte de la imagen';

	return (
		<div
			aria-label='Detección en vivo'
			aria-modal='true'
			className='fixed inset-0 z-50 flex flex-col bg-black'
			role='dialog'
		>
			<div className='relative min-h-0 flex-1' ref={marco}>
				<video
					autoPlay
					className='size-full object-contain'
					muted
					playsInline
					ref={video}
				/>
				{listo && vista && esc > 0 && (
					<div className='pointer-events-none absolute' style={zona}>
						<div
							className={`absolute rounded-sm border-[3px] ${
								vista.dudoso
									? 'border-amarillo border-dashed'
									: vista.maduro
										? 'border-pepino'
										: 'border-(--sobre)'
							}`}
							style={{
								left: `${vista.x0 * 100}%`,
								top: `${vista.y0 * 100}%`,
								width: `${(vista.x1 - vista.x0) * 100}%`,
								height: `${(vista.y1 - vista.y0) * 100}%`,
							}}
						>
							<span
								className={`${ETIQUETA} ${
									vista.y0 > 0.06 ? '-translate-y-full' : ''
								}`}
							>
								{vista.maduro ? 'Maduro' : 'Sobremaduro'} ·{' '}
								{pct(vista.confianza)}
								{vista.dudoso && ' · revisa a mano'}
							</span>
						</div>
					</div>
				)}
				<p className='bg-tinta/70 absolute inset-x-0 top-0 p-3 text-center text-sm font-medium text-white'>
					{mensaje}
				</p>
				{listo && vista && (
					<div
						aria-hidden='true'
						className='absolute inset-x-6 bottom-4 mx-auto max-w-sm'
					>
						<div
							className='h-2.5 rounded-full'
							style={{
								background:
									'linear-gradient(90deg,#2f8f1c,#b9d436 55%,#fbc105)',
							}}
						/>
						<div
							className='border-tinta absolute -top-1 size-4.5 -translate-x-1/2 rounded-full border-[3px] bg-white'
							style={{ left: `${vista.pSobre * 100}%` }}
						/>
						<div className='mt-1 flex justify-between text-xs font-semibold text-white'>
							<span>Maduro</span>
							<span>Sobremaduro</span>
						</div>
					</div>
				)}
			</div>
			<div className='bg-tinta flex items-center justify-between gap-4 px-6 py-5'>
				<button
					className='text-amarillo min-h-12 min-w-24 text-base font-semibold'
					onClick={onCerrar}
					type='button'
				>
					Cerrar
				</button>
				<button
					aria-label='Capturar y analizar con más detalle'
					className='border-claro bg-amarillo size-18 rounded-full border-4 transition-transform duration-150 active:scale-90 disabled:opacity-40'
					disabled={!camaraLista}
					onClick={capturar}
					type='button'
				/>
				<button
					aria-label='Cambiar de cámara'
					className='text-amarillo min-h-12 min-w-24 text-right text-base font-semibold'
					onClick={() =>
						setLado(l => (l === 'environment' ? 'user' : 'environment'))
					}
					type='button'
				>
					Girar
				</button>
			</div>
		</div>
	);
}
