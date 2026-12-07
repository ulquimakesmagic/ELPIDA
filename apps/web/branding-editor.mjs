import { BRANDING, BRANDING_FORMATS, DEFAULT_CROP, artworkCrop } from './branding-spec.mjs';
import { MAX_IMAGE_BYTES, normalizeMetadata } from './metadata.mjs';
import { h, icon, errorText } from './ui.mjs';

export function cropPreview(source, kind, crop, { editable = false } = {}) {
  const stage = h(`div.branding-stage.branding-${kind}`, editable ? { 'data-editable': '' } : {});
  const img = h('img', { alt: '', decoding: 'async' });
  let framing = crop;
  // Percent sizing keeps the framing aligned even if the preview is inserted or moved after the image resolves.
  function update() {
    if (!img.naturalWidth) return;
    try {
      const rect = artworkCrop(img.naturalWidth, img.naturalHeight, kind, framing);
      img.style.width = `${img.naturalWidth / rect.width * 100}%`;
      img.style.height = `${img.naturalHeight / rect.height * 100}%`;
      img.style.left = `${(rect.sourceWidth / 2 - rect.left) / rect.width * 100}%`;
      img.style.top = `${(rect.sourceHeight / 2 - rect.top) / rect.height * 100}%`;
      img.style.transform = `translate(-50%, -50%) rotate(${framing.rotation}deg)`;
    } catch { img.hidden = true; return; }
    img.hidden = false;
  }
  img.addEventListener('load', update);
  img.src = source;
  img.draggable = false;
  stage.append(img);
  return { stage, img, setCrop(value) { framing = value; update(); } };
}

export function artworkEditor(kind, initialSource, initialCrop, onChange) {
  const spec = BRANDING[kind], isBanner = kind === 'banner';
  const label = isBanner ? 'Token banner (optional)' : 'Token icon';
  const file = h('input.visually-hidden', { id: isBanner ? 'banner-file' : 'logo-file', type: 'file', accept: BRANDING_FORMATS.join(','), 'aria-required': String(!isBanner), 'aria-describedby': `branding-${kind}-hint branding-${kind}-error` });
  const error = h('p.error-text', { id: `branding-${kind}-error`, role: 'alert' });
  const preview = h('div.branding-edit');
  // A styled picker in place of the browser's "Choose File" control (Malik, 7 December 2026). The input itself is only
  // visually hidden, so keyboard focus, drag and drop and the validation focus still work.
  const fileName = h('span.small.muted.branding-file-name', initialSource ? 'Image added' : 'No image yet');
  file.addEventListener('change', () => { fileName.textContent = file.files[0]?.name ?? fileName.textContent; });
  const drop = h('div.branding-drop', h('label.field-label', { for: file.id }, label), file,
    h('div.branding-pick-row', h('label.btn.btn-secondary.btn-sm.branding-pick', { for: file.id }, icon('upload', 'icon-sm'), isBanner ? 'Choose banner' : 'Choose icon'),
      fileName, h('span.small.muted.branding-drop-note', 'or drop an image here')),
    h('p.hint', { id: `branding-${kind}-hint` }, `Recommended ${spec.width} × ${spec.height} px · ${spec.width / spec.height}:1 · Max 5 MB · PNG, JPEG, WebP or GIF`));
  const root = h('div.field', drop, preview, error);
  let source = initialSource, crop = initialCrop ?? { ...DEFAULT_CROP }, selection = 0;
  const report = e => { error.textContent = errorText(e); };

  function draw() {
    preview.replaceChildren();
    if (!source) return;
    const { img, stage, setCrop } = cropPreview(source, kind, crop, { editable: true });
    function change(next, commit = true) {
      try { artworkCrop(img.naturalWidth, img.naturalHeight, kind, next); }
      catch (e) { report(e); return false; }
      error.textContent = '';
      crop = next; setCrop(crop);
      if (commit) onChange(source, crop);
      return true;
    }
    const slider = (name, key, min, max, step) => {
      const input = h('input', { type: 'range', min, max, step, value: crop[key] });
      input.addEventListener('input', () => {
        if (!change({ ...crop, [key]: Number(input.value) })) input.value = crop[key];
      });
      return h('label.branding-slider', name, input);
    };
    let drag;
    stage.addEventListener('pointerdown', e => {
      if (img.hidden || !img.naturalWidth || e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, crop };
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointermove', e => {
      if (!drag) return;
      const rect = artworkCrop(img.naturalWidth, img.naturalHeight, kind, drag.crop);
      const clamp = n => Math.min(1, Math.max(0, n));
      change({ ...drag.crop,
        x: clamp(drag.crop.x - (e.clientX - drag.x) / stage.clientWidth * rect.width / rect.sourceWidth),
        y: clamp(drag.crop.y - (e.clientY - drag.y) / stage.clientHeight * rect.height / rect.sourceHeight),
      }, false);
    });
    stage.addEventListener('lostpointercapture', () => { if (drag) { drag = null; onChange(source, crop); draw(); } });
    const button = (title, click) => h('button.btn.btn-secondary.btn-sm', { type: 'button', on: { click } }, title);
    preview.append(stage, isBanner ? h('p.hint', 'Keep important text and artwork inside the guide for other platforms.') : null,
      h('div.branding-controls', slider('Zoom', 'zoom', 1, 4, .01), slider('Horizontal position', 'x', 0, 1, .01), slider('Vertical position', 'y', 0, 1, .01)),
      h('div.actions',
        button('Rotate right', () => { if (change({ ...DEFAULT_CROP, rotation: (crop.rotation + 90) % 360 })) draw(); }),
        button('Reset crop', () => { if (change({ ...DEFAULT_CROP })) draw(); }),
        button('Replace', () => file.click()),
        button('Remove', () => { selection++; file.value = ''; source = ''; crop = { ...DEFAULT_CROP }; onChange('', crop); error.textContent = ''; draw(); })));
  }

  async function load(upload) {
    if (!upload) return;
    const attempt = ++selection;
    error.textContent = '';
    try {
      if (!BRANDING_FORMATS.includes(upload.type) || upload.size > MAX_IMAGE_BYTES) throw new Error('Choose a PNG, JPEG, WebP or GIF up to 5 MB.');
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Elpida could not read this file.'));
        reader.readAsDataURL(upload);
      });
      normalizeMetadata({ [kind]: data });
      const img = new Image();
      img.src = data;
      await img.decode().catch(() => { throw new Error('This image could not be decoded.'); });
      const next = { ...DEFAULT_CROP };
      artworkCrop(img.naturalWidth, img.naturalHeight, kind, next);
      if (attempt !== selection) return;
      source = data; crop = next; onChange(source, crop); draw();
    } catch (e) {
      if (attempt === selection) { file.value = ''; report(e); }
    }
  }
  file.addEventListener('change', () => load(file.files[0]));
  drop.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
  drop.addEventListener('drop', e => { e.preventDefault(); if (e.dataTransfer.files[0]) fileName.textContent = e.dataTransfer.files[0].name; load(e.dataTransfer.files[0]); });
  draw();
  return root;
}
