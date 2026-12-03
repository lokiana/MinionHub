const colorPanelPicker = document.createElement('div');
colorPanelPicker.className = 'panelColorPicker';
colorPanelPicker.innerHTML = '<div class="panelColorPlane"><div class="colorSV" tabindex="0" role="slider" aria-label="Насыщенность и яркость"><i></i></div><input class="panelHue" type="range" min="0" max="359" aria-label="Цветовой тон"></div><div class="panelColorFields"><label><span>HEX</span><input aria-label="HEX цвета" class="panelHex" maxlength="7" spellcheck="false"></label></div>';
paletteBody.querySelector('.paletteContent').prepend(colorPanelPicker);

const panelSV = colorPanelPicker.querySelector('.colorSV');
const panelHue = colorPanelPicker.querySelector('.panelHue');
const panelHex = colorPanelPicker.querySelector('.panelHex');
const panelRGB = ['R', 'G', 'B'].map(channel => {
  const label = document.createElement('label');
  const field = document.createElement('input');
  field.inputMode = 'numeric';
  field.maxLength = 3;
  field.setAttribute('aria-label', channel);
  label.append(channel, field);
  colorPanelPicker.querySelector('.panelColorFields').append(label);
  return field;
});
let panelHSV = hsvFromHex($('#ink').value);
let panelColor = $('#ink').value;
function refreshPanelColor() {
  const color = $('#ink').value;
  if (color !== panelColor) {
    const next = hsvFromHex(color);
    if (!next.s) next.h = panelHSV.h;
    panelHSV = next;
    panelColor = color;
  }
  panelSV.style.backgroundColor = 'hsl(' + panelHSV.h + ',100%,50%)';
  const marker = panelSV.firstElementChild;
  marker.style.left = panelHSV.s * 100 + '%';
  marker.style.top = (1 - panelHSV.v) * 100 + '%';
  panelSV.setAttribute('aria-valuenow', Math.round(panelHSV.s * 100));
  panelSV.setAttribute('aria-valuetext', 'Насыщенность ' + Math.round(panelHSV.s * 100) + '%, яркость ' + Math.round(panelHSV.v * 100) + '%');
  panelHue.value = panelHSV.h;
  if (document.activeElement !== panelHex) panelHex.value = color.slice(1).toUpperCase();
  rgbFromHex(color).forEach((value, index) => {
    if (document.activeElement !== panelRGB[index]) panelRGB[index].value = value;
  });
}
function usePanelColor() {
  panelColor = hexFromHsv(panelHSV);
  selectPaletteColor(panelColor);
}
function inputPanelHex(value) {
  if (!/^#[a-f0-9]{6}$/i.test(value)) return;
  const next = hsvFromHex(value);
  if (!next.s) next.h = panelHSV.h;
  panelHSV = next;
  usePanelColor();
}

panelHex.closest('label').after(hexEyedropper(inputPanelHex));
panelHex.oninput = () => inputPanelHex('#' + panelHex.value.replace(/^#/, ''));
panelHex.onblur = refreshPanelColor;
for (const field of panelRGB) {
  field.oninput = () => {
    if (panelRGB.every(input => /^\d{1,3}$/.test(input.value))) {
      inputPanelHex(hexFromRgb(panelRGB.map(input => Number(input.value))));
    }
  };
  field.onblur = refreshPanelColor;
}
panelHue.oninput = () => {
  panelHSV.h = Number(panelHue.value);
  usePanelColor();
};
const pickPanelColor = event => {
  const rect = panelSV.getBoundingClientRect();
  panelHSV.s = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  panelHSV.v = 1 - clamp((event.clientY - rect.top) / rect.height, 0, 1);
  usePanelColor();
};
panelSV.onpointerdown = event => {
  if (event.button !== 0) return;
  event.preventDefault();
  panelSV.focus({ preventScroll: true });
  panelSV.setPointerCapture(event.pointerId);
  pickPanelColor(event);
};
panelSV.onpointermove = event => {
  if (panelSV.hasPointerCapture(event.pointerId)) pickPanelColor(event);
};
panelSV.onkeydown = event => {
  const step = event.shiftKey ? .1 : .01;
  const axes = { ArrowLeft: ['s', -step], ArrowRight: ['s', step], ArrowUp: ['v', step], ArrowDown: ['v', -step] };
  if (!Object.hasOwn(axes, event.key)) return;
  event.preventDefault();
  const [axis, delta] = axes[event.key];
  panelHSV[axis] = clamp(panelHSV[axis] + delta, 0, 1);
  usePanelColor();
};

const renderPaletteBeforePanelColor = renderPalette;
renderPalette = function () {
  renderPaletteBeforePanelColor();
  refreshPanelColor();
};
refreshPanelColor();
