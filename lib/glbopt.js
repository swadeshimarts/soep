// Makes an uploaded .glb lighter for phones: merges duplicate data, drops unused parts and shrinks big textures to
// 1024 px JPEGs (the only texture formats every AR viewer understands; no Draco/meshopt, which Scene Viewer / Quick Look may not read).
// Safe by design: on any problem, or when the result is not smaller, the original file is left as it is.
const fs = require('fs');
const path = require('path');
const { UPLOAD_DIR } = require('./config');

async function optimizeGlb(name) {
  const file = path.join(UPLOAD_DIR, path.basename(name));
  try {
    const [{ NodeIO }, { ALL_EXTENSIONS }, { dedup, prune, textureCompress }, sharp] =
      await Promise.all([import('@gltf-transform/core'), import('@gltf-transform/extensions'), import('@gltf-transform/functions'), import('sharp').then((m) => m.default)]);
    const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
    const doc = await io.read(file);
    const steps = [dedup(), prune()];
    // JPEG has no transparency, so textures are only converted when no material is see-through
    const opaque = doc.getRoot().listMaterials().every((m) => m.getAlphaMode() === 'OPAQUE');
    if (opaque) steps.push(textureCompress({ encoder: sharp, targetFormat: 'jpeg', resize: [1024, 1024], quality: 82 }));
    await doc.transform(...steps);
    const out = Buffer.from(await io.writeBinary(doc));
    if (out.length < fs.statSync(file).size && out.toString('latin1', 0, 4) === 'glTF') fs.writeFileSync(file, out);
  } catch (e) { console.error('GLB not optimized (kept as uploaded):', e.message); }
}
module.exports = { optimizeGlb };
