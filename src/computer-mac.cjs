const path = require('node:path');
const { app, screen, desktopCapturer, systemPreferences, shell } = require('electron');

let native;
function bindings() {
  native ??= require(app.isPackaged ? './computer-mac.node' : path.join(__dirname,'../dist/native/computer-mac.node'));
  return native;
}
function status() {
  return {
    screen:systemPreferences.getMediaAccessStatus('screen') === 'granted',
    accessibility:systemPreferences.isTrustedAccessibilityClient(false)
  };
}
function layout(display = screen.getPrimaryDisplay()) {
  return JSON.stringify([display.id,display.bounds,display.scaleFactor,display.rotation]);
}
async function capture() {
  const display = screen.getPrimaryDisplay();
  const bounds = display.bounds;
  const scale = Math.min(1,1440/bounds.width,1000/bounds.height);
  const sources = await desktopCapturer.getSources({types:['screen'], thumbnailSize:{
    width:Math.round(bounds.width*scale),height:Math.round(bounds.height*scale)
  }});
  const source = sources.find(s=>s.display_id===String(display.id));
  if (!source || source.thumbnail.isEmpty() || layout(display)!==layout()) throw new Error('Не удалось получить снимок основного экрана. Проверьте разрешение и повторите попытку.');
  const png = source.thumbnail.toPNG();
  return { frame:{bounds,layout:layout(display),width:png.readUInt32BE(16),height:png.readUInt32BE(20)},
    image:'data:image/png;base64,' + png.toString('base64') };
}
function request() {
  const permissions = status();
  if (!permissions.accessibility) systemPreferences.isTrustedAccessibilityClient(true);
  if (!permissions.screen) bindings().requestScreen();
  return status();
}
async function settings(kind) {
  const pane = { screen:'Privacy_ScreenCapture', accessibility:'Privacy_Accessibility' }[kind];
  if (!pane || !['screen','accessibility'].includes(kind)) throw new Error('Неизвестное системное разрешение.');
  await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?' + pane);
}

module.exports = {status,request,settings,capture,layout,
  focusApp:name=>bindings().focusApp(name), mouse:(...args)=>bindings().mouse(...args),key:(...args)=>bindings().key(...args),typeText:text=>bindings().typeText(text)};
