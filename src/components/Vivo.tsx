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
	deteccion: {
		clases: string[];
		imgsz: number;
		imgsz_vivo: number;
		conf_minima: number;
	};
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

const ETIQ =
	'absolute left-0 flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm font-bold whitespace-nowrap shadow-lg';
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
		ort.env.wasm.numThreads = 1; // un hilo: funciona en todos los celulares
		const opciones = { executionProviders: ['wasm'] };
		const cfg = (await fetch('/modelos/modelo.json').then(r =>
			r.json(),
		)) as Config;
		// Uno tras otro: crear los dos a la vez duplica la memoria que pide el celular.
		const det = await ort.InferenceSession.create(
			'/modelos/deteccion_vivo.onnx',
			opciones,
		);
		const cls = await ort.InferenceSession.create(
			'/modelos/clasificador.onnx',
			opciones,
		);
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
		const limite = setTimeout(
			() =>
				activo &&
				onError(
					'Los modelos tardan demasiado en cargar. Revisa tu conexión e inténtalo de nuevo.',
				),
			90000,
		);
		cargarMotor()
			.then(m => activo && setMotor(m))
			.finally(() => clearTimeout(limite))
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
		const ld = cfg.deteccion.imgsz_vivo; // el detector en vivo corre a menor resolución para ir más rápido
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
		let cuadroN = 0;
		let pCls = 0.5;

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
						// El clasificador cambia poco entre cuadros: corre uno de cada dos y así la caja sigue al pepino más rápido.
						if (cuadroN++ % 2 === 0) {
							const salCls = (
								await cls.run({
									[cls.inputNames[0]]: new ort.Tensor(
										'float32',
										aTensor(cuadro(v, ctxCls, lc), lc),
										[1, 3, lc, lc],
									),
								})
							)[cls.outputNames[0]];
							pCls = probabilidades(salCls.data as Float32Array)[iSobre];
						}
						const p = [0, 0];
						p[iSobre] = pCls;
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
	const color = !vista
		? '#ffffff'
		: vista.dudoso
			? '#fbc105'
			: vista.maduro
				? '#2f8f1c'
				: '#d98e00';
	const veredicto = vista ? (vista.maduro ? 'Maduro' : 'Sobremaduro') : '';
	const fpsTexto =
		fps >= 10 ? `${Math.round(fps)}` : fps.toFixed(1).replace('.', ',');

	return (
		<div
			aria-label='Detección en vivo'
			aria-modal='true'
			className='fixed inset-0 z-50 flex flex-col bg-black'
			role='dialog'
		>
			<div className='relative min-h-0 flex-1 overflow-hidden' ref={marco}>
				<video
					autoPlay
					className='size-full object-contain'
					muted
					playsInline
					ref={video}
				/>

				{/* Caja sobre el pepino: esquinas marcadas y etiqueta de color */}
				{listo && vista && esc > 0 && (
					<div className='pointer-events-none absolute' style={zona}>
						<div
							className='absolute'
							style={{
								left: `${vista.x0 * 100}%`,
								top: `${vista.y0 * 100}%`,
								width: `${(vista.x1 - vista.x0) * 100}%`,
								height: `${(vista.y1 - vista.y0) * 100}%`,
								border: `1px solid ${color}99`,
								boxShadow: `0 0 0 1px #0006`,
							}}
						>
							{[
								'top-0 left-0 border-t-4 border-l-4 rounded-tl-lg',
								'top-0 right-0 border-t-4 border-r-4 rounded-tr-lg',
								'bottom-0 left-0 border-b-4 border-l-4 rounded-bl-lg',
								'bottom-0 right-0 border-b-4 border-r-4 rounded-br-lg',
							].map(c => (
								<span
									className={`absolute size-5 ${c}`}
									key={c}
									style={{ borderColor: color }}
								/>
							))}
							<span
								className={`${ETIQ} ${
									vista.y0 > 0.07 ? '-top-1 -translate-y-full' : 'top-2 left-2'
								}`}
								style={{
									background: color,
									color: vista.dudoso || !vista.maduro ? '#0f0f0f' : '#fff',
								}}
							>
								{veredicto.toUpperCase()} · {pct(vista.confianza)}
							</span>
						</div>
					</div>
				)}

				{/* Guía de encuadre cuando no hay pepino */}
				{listo && !vista && (
					<div className='pointer-events-none absolute inset-0 grid place-items-center'>
						<div className='relative h-[46%] w-[72%] max-w-md animate-pulse'>
							{[
								'top-0 left-0 border-t-4 border-l-4 rounded-tl-2xl',
								'top-0 right-0 border-t-4 border-r-4 rounded-tr-2xl',
								'bottom-0 left-0 border-b-4 border-l-4 rounded-bl-2xl',
								'bottom-0 right-0 border-b-4 border-r-4 rounded-br-2xl',
							].map(c => (
								<span
									className={`absolute size-8 border-white/80 ${c}`}
									key={c}
								/>
							))}
						</div>
					</div>
				)}

				{/* Barra superior */}
				<div className='absolute inset-x-0 top-0 flex items-center justify-between bg-linear-to-b from-black/70 to-transparent p-4'>
					<span className='flex items-center gap-2 rounded-full bg-black/55 px-3.5 py-2 text-sm font-semibold text-white backdrop-blur'>
						<span
							className={`size-2.5 rounded-full ${listo ? 'animate-pulse bg-red-500' : 'bg-white/50'}`}
						/>
						{listo ? `EN VIVO · ${fpsTexto} FPS` : 'Preparando…'}
					</span>
					<button
						aria-label='Cerrar'
						className='grid size-11 place-items-center rounded-full bg-black/55 text-2xl leading-none text-white backdrop-blur active:scale-90'
						onClick={onCerrar}
						type='button'
					>
						×
					</button>
				</div>

				{/* Carga de modelos / cámara */}
				{!listo && (
					<div className='absolute inset-0 grid place-items-center bg-black/70 p-8 text-center text-white'>
						<div>
							<div className='border-amarillo mx-auto mb-4 size-12 animate-spin rounded-full border-4 border-t-transparent' />
							<p className='text-lg font-semibold'>
								{!motor ? 'Cargando los modelos…' : 'Abriendo la cámara…'}
							</p>
							{!motor && (
								<p className='mt-1 text-sm text-white/70'>
									La primera vez baja unos 17 MB.
								</p>
							)}
						</div>
					</div>
				)}
			</div>

			{/* Panel inferior con el resultado en vivo */}
			<div className='bg-tinta -mt-5 rounded-t-3xl px-5 pt-5 pb-6 text-white'>
				<div className='mx-auto max-w-md'>
					<div className='flex items-end justify-between gap-3'>
						<div className='min-w-0'>
							<p className='text-xs font-semibold tracking-widest text-white/60 uppercase'>
								Resultado en vivo
							</p>
							<p
								className='font-display text-4xl leading-none tracking-wide'
								style={{ color: vista ? color : '#ffffff99' }}
							>
								{vista ? veredicto : 'Busca un pepino'}
							</p>
						</div>
						{vista && (
							<p className='font-display text-4xl leading-none'>
								{pct(vista.confianza)}
							</p>
						)}
					</div>
					<div className='relative mt-4'>
						<div
							className='h-2.5 rounded-full'
							style={{
								background:
									'linear-gradient(90deg,#2f8f1c,#b9d436 55%,#fbc105)',
								opacity: vista ? 1 : 0.35,
							}}
						/>
						{vista && (
							<div
								className='absolute -top-1 size-4.5 -translate-x-1/2 rounded-full border-[3px] border-black bg-white transition-[left] duration-300'
								style={{ left: `${vista.pSobre * 100}%` }}
							/>
						)}
						<div className='mt-1.5 flex justify-between text-xs font-semibold text-white/80'>
							<span>Maduro</span>
							<span>Sobremaduro</span>
						</div>
					</div>
					{vista?.dudoso && (
						<p className='mt-3 text-xs text-white/60'>
							Resultado dudoso: revisa el pepino a mano.
						</p>
					)}
					<div className='mt-4 flex items-center gap-3'>
						<button
							className='bg-amarillo text-tinta flex min-h-12 flex-1 items-center justify-center gap-2 rounded-full px-5 text-base font-bold transition-transform active:scale-95 disabled:opacity-40'
							disabled={!camaraLista}
							onClick={capturar}
							type='button'
						>
							Analizar esta foto con más detalle
						</button>
						<button
							aria-label='Cambiar de cámara'
							className='min-h-12 rounded-full border border-white/30 px-5 text-base font-semibold text-white active:scale-95'
							onClick={() =>
								setLado(l => (l === 'environment' ? 'user' : 'environment'))
							}
							type='button'
						>
							Girar
						</button>
					</div>
				</div>
			</div>
		</div>
	);
}
