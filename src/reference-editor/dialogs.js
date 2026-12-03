function ask(title, value='') {
  return new Promise(resolve => {
    const d=document.createElement('dialog');
    const form=document.createElement('form'); form.method='dialog';
    const label=document.createElement('label'); label.textContent=title;
    const input=document.createElement('input'); input.value=value; input.required=true;
    const actions=document.createElement('div'); actions.className='dialogActions';
    const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Отмена';cancel.className='btn';
    const ok=document.createElement('button');ok.textContent='Готово';ok.className='btn primary';
    actions.append(cancel,ok);form.append(label,input,actions);d.append(form);document.body.append(d);
    let result=null;cancel.onclick=()=>d.close();form.onsubmit=()=>{result=input.value};
    d.onclose=()=>{d.remove();resolve(result)};d.showModal();input.focus();input.select();
  });
}
