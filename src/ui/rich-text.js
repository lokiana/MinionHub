'use strict';

const RichText = (() => {
  const listPrefix = /^([ \t]*)(?:([-+*•])|(\d+)([.)]))[ \t]+/;
  const editors = new WeakMap();
  const valueProperty = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value');
  const commands = {bold:'bold', italic:'italic', bullets:'insertUnorderedList', numbers:'insertOrderedList'};

  function write(surface, value) {
    const fragment=document.createDocumentFragment();
    const mode=surface.dataset.listMode;
    let list, fence;
    for(const line of value.split('\n')) {
      const fencedLine=!mode && /^[ \t]*(`{3,}|~{3,})/.exec(line);
      const literal=mode==='literal' || Boolean(fence || fencedLine);
      if(fencedLine) {
        const marker=fencedLine[1];
        if(!fence) fence=marker;
        else if(marker[0]===fence[0] && marker.length>=fence.length && !line.slice(fencedLine[0].length).trim()) fence=null;
      }
      const prefix=literal?null:listPrefix.exec(line);
      const tag=prefix?(prefix[3]?'OL':'UL'):list?.tagName||'UL';
      if((prefix || mode) && list?.tagName!==tag) {
        list=document.createElement(tag);
        if(prefix?.[3] && Number(prefix[3])!==1) list.setAttribute('start',prefix[3]);
        fragment.append(list);
      } else if(!prefix && !mode) list=null;
      const heading=!literal && !mode && !prefix && /^(#{1,6})[ \t]+(.+)$/.exec(line);
      const row=document.createElement(list?'li':heading?'h'+heading[1].length:'div');
      if(prefix) row.dataset.prefix=prefix[0];
      const text=prefix?line.slice(prefix[0].length):heading?heading[2]:line;
      let end=0;
      if(!literal) {
        for(const mark of text.matchAll(/`[^`\r\n]+`|\*\*([^*\r\n]+)\*\*|\*([^*\r\n]+)\*/g)) {
          row.append(text.slice(end,mark.index));
          if(mark[1]) {
            const strong=document.createElement('strong');
            strong.textContent=mark[1];
            row.append(strong);
          } else if(mark[2]) {
            const em=document.createElement('em');
            em.textContent=mark[2];
            row.append(em);
          } else row.append(mark[0]);
          end=mark.index+mark[0].length;
        }
      }
      if(end<text.length) row.append(text.slice(end));
      if(!row.childNodes.length) row.append(document.createElement('br'));
      (list||fragment).append(row);
    }
    surface.replaceChildren(fragment);
    surface.toggleAttribute('data-empty',!value.trim());
  }

  function inline(node,inBold=false) {
    if(node.nodeType===Node.TEXT_NODE) return node.data.replace(/\u00a0/g,' ');
    if(node.nodeName==='BR') return '\n';
    const bold=node.matches?.('b,strong');
    const content=[...node.childNodes].map(child=>inline(child,inBold||bold)).join('');
    const mark=bold && !inBold?'**':node.matches?.('i,em')?'*':'';
    return mark?content.replace(/[^\n]+/g,line=>line.replace(/\S(?:.*\S)?/,text=>mark+text+mark)):content;
  }

  function read(surface) {
    const lines=[];
    const mode=surface.dataset.listMode;
    let unlisted=false;
    function blocks(parent,prefix='',inItem=false) {
      let text='', first=true;
      const emit=()=>{
        if(!inItem) unlisted=true;
        const content=text.replace(/\n$/,'');
        lines.push((first && (!mode || content.trim())?prefix:'')+content);
        first=false;
        text='';
      };
      for(const node of parent.childNodes) {
        if(node.matches?.('ul,ol')) {
          if(text || (first && prefix)) emit();
          let number=Number(node.getAttribute('start')||1);
          for(const item of node.children) {
            if(item.nodeName!=='LI') continue;
            const old=listPrefix.exec(item.dataset.prefix||'');
            const ordered=node.nodeName==='OL';
            const marker=ordered?(number++)+(old?.[4]||'.')+' ':old?.[2]||'-';
            blocks(item,mode==='literal'?'':(old?.[1]||'')+marker+(ordered?'':' '),true);
          }
          first=false;
        } else if(node.matches?.('h1,h2,h3,h4,h5,h6')) {
          if(text) emit();
          blocks(node,'#'.repeat(Number(node.nodeName[1]))+' ',inItem);
          first=false;
        } else if(node.matches?.('div,p')) {
          if(text) emit();
          blocks(node,first?prefix:'',inItem);
          first=false;
        } else text+=inline(node,mode==='literal');
      }
      if(text || first) emit();
    }
    blocks(surface);
    return {value:lines.join('\n'),unlisted};
  }

  function visible(input) { return editors.get(input)||input; }
  function backing(surface) { return surface.closest('.format-editor')?.querySelector('textarea'); }
  function selection(input) {
    const surface=visible(input);
    const current=getSelection();
    if(!current.rangeCount || !surface.contains(current.anchorNode) || !surface.contains(current.focusNode)) return null;
    const position=(node,offset)=>{
      const range=document.createRange();
      range.selectNodeContents(surface);
      range.setEnd(node,offset);
      return range.toString().length;
    };
    return [position(current.anchorNode,current.anchorOffset),position(current.focusNode,current.focusOffset)];
  }
  function restoreSelection(input,saved) {
    if(!saved) return;
    const surface=visible(input);
    const locate=offset=>{
      const walker=document.createTreeWalker(surface,NodeFilter.SHOW_TEXT);
      while(walker.nextNode()) {
        const node=walker.currentNode;
        if(offset<=node.length) return [node,offset];
        offset-=node.length;
      }
      return [surface,surface.childNodes.length];
    };
    getSelection().setBaseAndExtent(...locate(saved[0]),...locate(saved[1]));
  }
  function end(input) {
    const surface=visible(input);
    if(surface===input) {
      input.setSelectionRange(input.value.length,input.value.length);
      return;
    }
    let line=surface;
    while(line.lastElementChild?.matches('div,p,ul,ol,li')) line=line.lastElementChild;
    const offset=line.childNodes.length-(line.lastChild?.nodeName==='BR'?1:0);
    getSelection().setPosition(line,offset);
  }
  function sync(input,surface) {
    const {value,unlisted}=read(surface);
    if(input.maxLength>=0 && value.length>input.maxLength) {
      write(surface,input.value);
      end(input);
      return;
    }
    if(surface.dataset.listMode && unlisted) {
      const saved=selection(input);
      write(surface,value);
      if(saved && value.trim()) restoreSelection(input,saved);
      else end(input);
    }
    surface.toggleAttribute('data-empty',!value.trim());
    if(value===input.value) return;
    valueProperty.set.call(input,value);
    surface.removeAttribute('aria-invalid');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  function format(button) {
    const surface=button.closest('.format-editor').querySelector('.rich-input');
    const input=backing(surface);
    if(input.disabled || input.readOnly) return;
    surface.focus({preventScroll:true});
    if(!surface.contains(getSelection().anchorNode)) end(input);
    const saved=button.dataset.format!=='bold'?selection(input):null;
    const command=commands[button.dataset.format];
    if(surface.dataset.listMode && saved && document.queryCommandState(command)) return;
    document.execCommand(command);
    sync(input,surface);
    if(saved?.[0] && saved[0]===saved[1]) restoreSelection(input,saved);
    updateButtons(surface);
  }
  function updateButtons(surface) {
    for(const button of surface.closest('.format-editor').querySelectorAll('[data-format]')) {
      button.setAttribute('aria-pressed',String(document.queryCommandState(commands[button.dataset.format])));
    }
  }
  function mount(root) {
    for(const surface of root.querySelectorAll('.rich-input')) {
      const input=backing(surface);
      if(editors.has(input)) continue;
      editors.set(input,surface);
      surface.classList.add(...input.classList);
      surface.dataset.editorName=input.name;
      surface.dataset.placeholder=input.placeholder;
      surface.setAttribute('role','textbox');
      surface.setAttribute('aria-multiline','true');
      for(const name of ['aria-label','aria-describedby']) {
        if(input.hasAttribute(name)) surface.setAttribute(name,input.getAttribute(name));
      }
      surface.contentEditable=String(!input.disabled && !input.readOnly);
      if(input.disabled) surface.setAttribute('aria-disabled','true');
      if(input.required) surface.setAttribute('aria-required','true');
      input.tabIndex=-1;
      input.setAttribute('aria-hidden','true');
      write(surface,input.value);
      Object.defineProperty(input,'value',{
        get(){ return valueProperty.get.call(this); },
        set(value){
          if(String(value)===valueProperty.get.call(this)) return;
          valueProperty.set.call(this,value);
          write(surface,valueProperty.get.call(this));
          surface.removeAttribute('aria-invalid');
        }
      });
      input.addEventListener('invalid',()=>{
        surface.setAttribute('aria-invalid','true');
        surface.focus();
      });
      surface.addEventListener('input',event=>{
        event.stopPropagation();
        if(!event.isComposing) sync(input,surface);
      });
      surface.addEventListener('compositionend',()=>sync(input,surface));
      if(surface.dataset.listMode) surface.addEventListener('keydown',event=>{
        if(event.key!=='Enter' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
        const current=getSelection();
        const node=current.anchorNode;
        const item=(node?.nodeType===Node.ELEMENT_NODE?node:node?.parentElement)?.closest('li');
        if(item && surface.contains(item) && current.isCollapsed && !item.textContent.trim()) event.preventDefault();
        else if(event.shiftKey) {
          event.preventDefault();
          document.execCommand('insertParagraph');
        }
      });
      surface.addEventListener('paste',event=>{
        event.preventDefault();
        const text=event.clipboardData.getData('text/plain').replace(/\r\n?/g,'\n');
        if(input.name==='description' && /^(?:#{1,6}[ \t]+|[ \t]*(?:[-+*•]|\d+[.)])[ \t]+)|\*\*[^*\n]+\*\*/m.test(text)) {
          const formatted=document.createElement('div');
          write(formatted,text);
          document.execCommand('insertHTML',false,formatted.innerHTML);
        } else document.execCommand('insertText',false,text);
        sync(input,surface);
      });
      surface.addEventListener('drop',event=>event.preventDefault());
    }
  }
  document.addEventListener('selectionchange',()=>{
    const node=getSelection()?.anchorNode;
    const surface=(node?.nodeType===Node.ELEMENT_NODE?node:node?.parentElement)?.closest('.rich-input');
    if(surface) updateButtons(surface);
  });

  return {listPrefix,mount,visible,backing,format,end,selection,restoreSelection};
})();
