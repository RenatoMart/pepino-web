# Madurez del pepino · UPN

Web que clasifica la foto de un pepino en **maduro** o **sobremaduro** con YOLO11n-cls (Ultralytics).
Los modelos se entrenaron en Google Colab con 2 360 fotos distintas (sin copias entre entrenamiento y prueba); el
clasificador acertó 92,4 % en la prueba (218 de 236).

## Cómo funciona
- `src/`: Next.js 16 (App Router), Tailwind 4 y TypeScript. La portada (`src/components/InicioPepino.tsx`) muestra un
  pepino que revienta y deja salir el logo de la UPN.
- `api/analizar.py`: función de Python en Vercel. Recibe la foto, la ajusta a 320 × 320 con bordes negros (igual que
  en el entrenamiento) y ejecuta `api/_modelo/best.onnx` con `cv2.dnn`. No guarda fotos.
- **Detección en vivo** (botón extra): la cámara no se detiene y los dos modelos (detector y clasificador) corren en el
  navegador con `onnxruntime-web`, cuadro por cuadro, dibujando la caja y «Maduro / Sobremaduro». No envía nada al
  servidor; el botón de captura sí manda la foto a `api/analizar.py` para el análisis completo. El código está en
  `src/components/Vivo.tsx` y `src/lib/deteccion.ts` (misma matemática que `api/_nucleo.py`). `preparar-vivo.mjs`
  copia a `public/` el motor WebAssembly y los modelos (se ejecuta solo con `npm run dev` y `npm run build`).
- Si la confianza es menor de 0,70 avisa que el resultado es dudoso y conviene revisar a mano.

## Desarrollo
```
npm ci
python -m venv .venvapi && .venvapi/bin/pip install -r requirements.txt
.venvapi/bin/python scripts/servidor_local.py   # API en el puerto 8000
npm run dev                                     # web en el puerto 3000
```
Comprobar que la web responde igual que el entrenamiento:
`.venvapi/bin/python scripts/probar_paridad.py <carpeta PYTHON del proyecto de entrenamiento>`

## Límites conocidos
- La detección en vivo baja unos 17 MB la primera vez y necesita HTTPS (o `localhost`). Con un solo hilo de WebAssembly
  la velocidad depende del equipo; no se midió en celulares.
- El rechazo de «no hay pepino» es débil: el detector marca figuras amarillas o verdes que no son pepinos.
- El modelo se entrenó con fotos de un pepino sobre tierra; en otros fondos no está probado.
