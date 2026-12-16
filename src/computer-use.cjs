const { EventEmitter, once } = require('node:events');

const actions = ['screenshot', 'focus_app', 'click', 'double_click', 'right_click', 'move', 'drag', 'scroll', 'type', 'key', 'release'];
const computerTool = {
  name:'office_computer',
  description:'Last resort for a UI-only step on the shared Mac. First use the shell to check the relevant noninteractive route. To begin, call screenshot with backgroundCheck and fallbackReason. Use focus_app for a running app. Coordinates are pixels of the last screenshot from its top left. Drag to endX,endY. Scroll by deltaY (positive down) and optional deltaX. Type Unicode or send shortcuts with key. Verify the step and call release immediately.',
  inputSchema:{ type:'object', additionalProperties:false, required:['action'], properties:{
    action:{type:'string',enum:actions},
    backgroundCheck:{type:'string',description:'On the first screenshot, quote a distinctive literal fragment of the relevant completed shell command, e.g. command -v gws. Omit credentials.',maxLength:200},
    fallbackReason:{type:'string',description:'On the first screenshot, explain in Russian what the check showed and which specific step still requires the live desktop. Omit credentials.',maxLength:500},
    app:{type:'string',maxLength:120}, x:{type:'integer'}, y:{type:'integer'}, endX:{type:'integer'}, endY:{type:'integer'},
    deltaY:{type:'integer',minimum:-2000,maximum:2000}, deltaX:{type:'integer',minimum:-2000,maximum:2000},
    text:{type:'string',maxLength:2048}, key:{type:'string',maxLength:80}
  }}
};

const keys = {
  a:0,s:1,d:2,f:3,h:4,g:5,z:6,x:7,c:8,v:9,b:11,q:12,w:13,e:14,r:15,y:16,t:17,
  '1':18,'2':19,'3':20,'4':21,'6':22,'5':23,'=':24,'9':25,'7':26,'-':27,'8':28,'0':29,
  ']':30,o:31,u:32,'[':33,i:34,p:35,return:36,enter:36,l:37,j:38,"'":39,k:40,';':41,
  '\\':42,',':43,'/':44,n:45,m:46,'.':47,tab:48,space:49,'`':50,backspace:51,escape:53,
  home:115,pageup:116,delete:117,end:119,pagedown:121,left:123,right:124,down:125,up:126,
  f1:122,f2:120,f3:99,f4:118,f5:96,f6:97,f7:98,f8:100,f9:101,f10:109,f11:103,f12:111
};
const modifiers = {command:1<<20,cmd:1<<20,option:1<<19,alt:1<<19,control:1<<18,ctrl:1<<18,shift:1<<17};
function shortcut(value) {
  const parts = typeof value === 'string' ? value.trim().toLowerCase().split('+') : [];
  const key = parts.pop();
  if (!Object.hasOwn(keys,key) || parts.some(p=>!Object.hasOwn(modifiers,p))) throw new Error('Неизвестное сочетание клавиш.');
  return [keys[key], parts.reduce((flags,m)=>flags|modifiers[m],0)];
}

function point(frame, x, y) {
  if (!Number.isInteger(x) || !Number.isInteger(y) || x<0 || y<0 || x>=frame.width || y>=frame.height) {
    throw new Error('Координаты вне снимка экрана.');
  }
  const b = frame.bounds;
  return [b.x + Math.floor(x*b.width/frame.width), b.y + Math.floor(y*b.height/frame.height)];
}

function createComputerUse(host) {
  const events = new EventEmitter();
  events.setMaxListeners(0);
  let owner;
  function checkPermissions(action) {
    const status = host.status();
    if (!status.screen) throw new Error('В настройках macOS разрешите запись экрана для запущенного MinionHub.');
    if (action !== 'screenshot' && !status.accessibility) throw new Error('В настройках macOS разрешите универсальный доступ для управления мышью и клавиатурой.');
  }
  return {
    session(signal, approve, onWait) {
      const lifetime = new AbortController();
      const active = AbortSignal.any([signal, lifetime.signal]);
      let frame, approval, pending = false;
      function release() {
        frame = null;
        if (owner === lifetime) { owner = null; events.emit('available'); }
      }
      active.addEventListener('abort',release,{once:true});
      return {
        close() { lifetime.abort(); },
        async call(args = {}) {
          active.throwIfAborted();
          if (!actions.includes(args.action)) throw new Error('Неизвестное действие с компьютером.');
          if (pending) throw new Error('Дождитесь результата предыдущего действия с компьютером.');
          if (args.action === 'release') {
            release();
            return 'Управление экраном освобождено.';
          }
          pending = true;
          try {
            checkPermissions(args.action);
            if (approve && !(await (approval ??= approve()))) throw new Error('Пользователь отклонил управление компьютером для этой карточки.');
            active.throwIfAborted();
            if (owner && owner !== lifetime) {
              onWait?.(true);
              try { while (owner && owner !== lifetime) await once(events,'available',{signal:active}); }
              finally { if (!active.aborted) onWait?.(false); }
            }
            active.throwIfAborted();
            checkPermissions(args.action);
            owner = lifetime;
            if (args.action === 'screenshot') {
              const capture = await host.capture();
              active.throwIfAborted();
              frame = capture.frame;
              return {text:`Основной экран · ${frame.width} × ${frame.height} пикселей`, image:capture.image};
            }
            if (!frame || frame.layout !== host.layout()) throw new Error('Сначала получите новый снимок основного экрана.');
            if (args.action === 'focus_app') {
              if (typeof args.app !== 'string' || !args.app.trim() || args.app.length>120) throw new Error('Укажите название открытого приложения.');
              host.focusApp(args.app.trim());
              frame = null;
            } else if (args.action === 'type') {
              if (typeof args.text !== 'string' || !args.text.length || args.text.length>2048) throw new Error('Введите от 1 до 2048 символов.');
              host.typeText(args.text);
            } else if (args.action === 'key') {
              host.key(...shortcut(args.key));
            } else {
              const start = point(frame,args.x,args.y);
              let end = [0,0];
              if (args.action === 'drag') end = point(frame,args.endX,args.endY);
              if (args.action === 'scroll') {
                end = [args.deltaX ?? 0,args.deltaY ?? 0];
                if (end.some(v=>!Number.isInteger(v) || Math.abs(v)>2000) || !end.some(Boolean)) throw new Error('Укажите смещение прокрутки до 2000 пикселей.');
              }
              host.mouse(args.action,...start,...end);
            }
            return 'Событие отправлено. Проверьте результат по новому снимку экрана.';
          } finally { pending = false; }
        }
      };
    }
  };
}

module.exports = { createComputerUse, computerTool };
