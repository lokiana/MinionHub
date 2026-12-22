'use strict';

const TaskModelViewer=(()=>{
  const viewers=new WeakMap();
  async function parse(bytes,name) {
    const T=MinionThree;
    const buffer=bytes instanceof ArrayBuffer?bytes:new Uint8Array(bytes).buffer;
    const ext=name.split('.').at(-1).toLowerCase();
    if(ext==='obj') return new T.OBJLoader().parse(new TextDecoder().decode(buffer));
    if(ext==='stl') {
      const geometry=new T.STLLoader().parse(buffer);
      return new T.Mesh(geometry,new T.MeshStandardMaterial({color:0x9ab0d9,vertexColors:Boolean(geometry.hasColors)}));
    }
    const loader=new T.GLTFLoader();
    let worker,allocated=0,sequence=0;
    const pending=new Map();
    const fail=()=>{
      for (const {reject} of pending.values()) reject(new Error('Ошибка декодирования модели.'));
      pending.clear();
    };
    loader.setMeshoptDecoder({supported:true,ready:Promise.resolve(),decodeGltfBufferAsync(count,size,...data) {
      if(!Number.isSafeInteger(count) || count<=0 || !Number.isInteger(size) || size<=0 || size>256 ||
          (allocated+=count*size)>256*1024*1024) throw Error('Слишком большая модель.');
      if(!worker) {
        worker=new Worker('meshopt-worker.js');
        worker.onerror=fail;
        worker.onmessage=({data:{id,bytes}})=>{
          const job=pending.get(id);
          pending.delete(id);
          if(bytes) job?.resolve(bytes);
          else job?.reject(new Error('Некорректная геометрия.'));
        };
      }
      return new Promise((resolve,reject)=>{
        const id=++sequence;
        pending.set(id,{resolve,reject});
        worker.postMessage({id,args:[count,size,...data]});
      });
    }});
    try { return (await loader.parseAsync(buffer,'')).scene; }
    finally { worker?.terminate(); fail(); }
  }
  function disposeScene(scene) {
    const resources=new Set();
    scene?.traverse(node=>{
      if(node.geometry) resources.add(node.geometry);
      for(const material of [].concat(node.material||[])) {
        for(const value of Object.values(material)) if(value?.isTexture) resources.add(value);
        resources.add(material);
      }
    });
    for(const resource of resources) resource.dispose();
  }
  async function mount(host,load,name,thumbnail=false) {
    host.innerHTML='<p class="preview-message subtle">Загрузка модели…</p>';
    let renderer, scene, model, controls, observer, wire;
    let closed=false;
    const cleanup=()=>{
      closed=true;
      observer?.disconnect();
      controls?.dispose();
      disposeScene(scene||model);
      wire?.dispose();
      renderer?.dispose();
      renderer?.forceContextLoss();
      viewers.delete(host);
    };
    viewers.set(host,cleanup);
    try {
      model=await parse(await load,name);
      if(closed || (!thumbnail && !host.isConnected)) { disposeScene(model); return; }
      const T=MinionThree;
      const box=new T.Box3().setFromObject(model);
      const size=box.getSize(new T.Vector3());
      const center=box.getCenter(new T.Vector3());
      const largest=Math.max(size.x,size.y,size.z);
      if(!Number.isFinite(largest) || largest<=0) throw new Error('Empty model');
      const scale=2/largest;
      model.scale.multiplyScalar(scale);
      model.position.sub(center).multiplyScalar(scale);
      scene=new T.Scene();
      scene.background=new T.Color(0x1a2639);
      scene.add(model);
      const grid=new T.GridHelper(12,24,0x54708b,0x34455e);
      grid.position.y=new T.Box3().setFromObject(model).min.y-.005;
      scene.add(grid,new T.HemisphereLight(0xe8eeff,0x6e687f,2.25));
      const light=new T.DirectionalLight(0xfffaed,2);
      light.position.set(4,5,3);
      scene.add(light);
      const camera=new T.PerspectiveCamera(37,1,.02,100);
      camera.position.set(3.3,2.1,4);
      renderer=new T.WebGLRenderer({antialias:true});
      renderer.setPixelRatio(Math.min(devicePixelRatio||1,2));
      const canvas=renderer.domElement;
      if(thumbnail) {
        renderer.setPixelRatio(1);
        renderer.setSize(520,360);
        camera.aspect=520/360;
        camera.lookAt(0,0,0);
        camera.updateProjectionMatrix();
        renderer.render(scene,camera);
        const image=canvas.toDataURL('image/webp',.9);
        cleanup();
        return image;
      }
      canvas.tabIndex=0;
      canvas.setAttribute('aria-label','Предпросмотр модели. Перетаскивание поворачивает модель, колесо изменяет масштаб.');
      host.innerHTML='<div class="model-controls"><button type="button" class="btn small" aria-pressed="true">Материал</button><button type="button" class="btn small" aria-pressed="false">Сетка</button><button type="button" class="btn small">Сбросить вид</button></div><div class="model-canvas"></div>';
      const stage=host.querySelector('.model-canvas');
      stage.append(canvas);
      controls=new T.OrbitControls(camera,canvas);
      controls.minDistance=1.2;
      controls.maxDistance=15;
      controls.enablePan=false;
      controls.saveState();
      const draw=()=>renderer.render(scene,camera);
      controls.addEventListener('change',draw);
      observer=new ResizeObserver(()=>{
        const {clientWidth:width,clientHeight:height}=stage;
        if(!width || !height) return;
        camera.aspect=width/height;
        camera.updateProjectionMatrix();
        renderer.setSize(width,height,false);
        draw();
      });
      observer.observe(stage);
      wire=new T.MeshBasicMaterial({color:0xa9b9ed,wireframe:true});
      const [solid,gridButton,reset]=host.querySelectorAll('button');
      const setWire=enabled=>{
        scene.overrideMaterial=enabled?wire:null;
        solid.setAttribute('aria-pressed',String(!enabled));
        gridButton.setAttribute('aria-pressed',String(enabled));
        draw();
      };
      solid.addEventListener('click',()=>setWire(false));
      gridButton.addEventListener('click',()=>setWire(true));
      reset.addEventListener('click',()=>controls.reset());
      canvas.addEventListener('keydown',event=>{
        const direction={ArrowLeft:[-.14,0],ArrowRight:[.14,0],ArrowUp:[0,-.14],ArrowDown:[0,.14]}[event.key];
        if(!direction) return;
        event.preventDefault();
        const offset=camera.position.clone().sub(controls.target);
        const radius=offset.length();
        const long=Math.atan2(offset.x,offset.z)+direction[0];
        const lat=Math.max(.05,Math.min(Math.PI-.05,Math.acos(offset.y/radius)+direction[1]));
        camera.position.set(radius*Math.sin(lat)*Math.sin(long),radius*Math.cos(lat),radius*Math.sin(lat)*Math.cos(long)).add(controls.target);
        controls.update();
      });
    } catch {
      if(closed) return;
      cleanup();
      if(host.isConnected) host.innerHTML='<p class="preview-message subtle">Не удалось показать модель. Скачайте файл, чтобы открыть его в 3D-редакторе.</p>';
    }
  }
  return { mount,thumbnail:bytes=>mount(document.createElement('div'),bytes,'preview.glb',true),dispose:host=>viewers.get(host)?.() };
})();
