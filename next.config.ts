import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
	// Quita el indicador de Next.js (el círculo de abajo a la izquierda) en desarrollo.
	devIndicators: false,
	// Vercel no necesita 'standalone'; solo se usa al construir la imagen de Docker.
	output: process.env.VERCEL ? undefined : 'standalone',
	// Aislamiento entre orígenes: permite que el motor ONNX use varios hilos en la detección en vivo (más cuadros por segundo).
	async headers() {
		return [
			{
				source: '/:path*',
				headers: [
					{ key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
					{ key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
				],
			},
		];
	},
	// En desarrollo, las llamadas a la función de Python se redirigen al servidor local (scripts/servidor_local.py).
	async rewrites() {
		if (process.env.NODE_ENV !== 'development') return [];
		return [
			{
				source: '/api/analizar',
				destination: 'http://127.0.0.1:8000/api/analizar',
			},
		];
	},
};

export default nextConfig;
