(async () => {
  'use strict';
  const revealGroups='[data-build],[data-auto-reveal]',hiddenGroups='[data-build].unrevealed,[data-auto-reveal].unrevealed';
  /** Count elapsed presentation time independently of pauses and wall-clock changes. */
  class PresentationClock {
    constructor(now=()=>performance.now()){this.now=now;this.accumulated=0;this.since=null;}
    start(){if(this.since===null)this.since=this.now();}
    pause(){if(this.since!==null){this.accumulated+=this.now()-this.since;this.since=null;}}
    reset(){this.accumulated=0;if(this.since!==null)this.since=this.now();}
    elapsed(){return this.accumulated+(this.since===null?0:this.now()-this.since);}
    get running(){return this.since!==null;}
  }
  /** Respect reveal boundaries and never invent a build before the first slide. */
  function nextState(current,revealed,delta,hasBuild,count){
    if(delta>0&&hasBuild&&!revealed)return {current,revealed:true};
    if(delta<0&&hasBuild&&revealed)return {current,revealed:false};
    const next=Math.max(0,Math.min(count-1,current+delta));
    return {current:next,revealed:next===current?revealed:delta<0};
  }
  /** Count numbered reveal groups, retaining unnumbered legacy reveals as step one. */
  function buildCount(html){
    const groups=[...html.matchAll(/\bdata-build(?=\s|=|>)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)];
    return groups.reduce((count,group)=>Math.max(count,Math.min(50,Math.max(1,Math.floor(Number(group[1]||group[2]||group[3]))||1))),0);
  }
  /** Advance one reveal at a time and restore all reveals when navigating back a slide. */
  function nextBuildState(current,revealed,delta,counts,hidden=[]){
    const limit=counts[current]||0,step=Math.max(0,Math.min(limit,Number(revealed)||0));
    if(delta>0&&step<limit)return {current,revealed:step+1};
    if(delta<0&&step>0)return {current,revealed:step-1};
    const candidates=counts.map((_,index)=>index).filter(index=>!hidden[index]);
    const next=(delta>0?candidates.find(index=>index>current):candidates.findLast(index=>index<current))??current;
    return {current:next,revealed:next===current?step:delta<0?counts[next]||0:0};
  }
  /** Keep original slide numbers while filtering the normal slideshow route. */
  function shownIndices(slides){return slides.flatMap((slide,index)=>slide.hidden?[]:[index]);}
  /** Keep one keyboard entry point and follow navigation only while the rail has focus. */
  function updateProgressRail(nav,current){
    const activeElement=nav.ownerDocument.activeElement,focused=nav.contains(activeElement),points=[...nav.querySelectorAll('[data-index]')];
    const focusPoint=points.find(button=>Number(button.dataset.index)===current)||points.find(button=>Number(button.dataset.index)>current)||points.at(-1);
    for(const button of points){const index=Number(button.dataset.index);button.setAttribute('aria-current',String(index===current));button.tabIndex=button===focusPoint?0:-1;button.classList.toggle('is-past',index<current);}
    if(focused&&focusPoint!==activeElement)focusPoint?.focus({preventScroll:true});
    focusPoint?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  /** Start on the requested visible slide or the next visible slide, with a safe empty result. */
  function startIndex(slides,requested=0){const shown=shownIndices(slides);return shown.find(index=>index>=requested)??shown[0]??-1;}
  /** Format a duration without wrapping after an hour. */
  function duration(milliseconds){const total=Math.floor(Math.max(0,milliseconds)/1000);const seconds=String(total%60).padStart(2,'0');const minutes=String(Math.floor(total/60)%60).padStart(2,'0');return total>=3600?`${Math.floor(total/3600)}:${minutes}:${seconds}`:`${minutes}:${seconds}`;}
  /** Preserve editing, focused controls and system shortcuts while accepting slide-advance keys. */
  function keyAction(event,{active=false,editing=false,control=false,dialog=false}={}){
    if(dialog||event.defaultPrevented||event.isComposing||event.repeat||event.ctrlKey||event.metaKey||event.altKey)return null;
    if(event.key==='Escape')return active?'end':null;
    if(editing||(control&&['Enter',' '].includes(event.key)))return null;
    const actions={ArrowRight:'next',ArrowDown:'next',PageDown:'next',ArrowLeft:'previous',ArrowUp:'previous',PageUp:'previous',Backspace:'previous',Delete:'previous',Home:'first',End:'last'};
    return actions[event.key]||(active&&(event.key==='Enter'||event.key.length===1)?'next':null);
  }
  /** Read a finite, nonnegative animation time, inheriting the nearest explicit value. */
  function animationTime(element,name,fallback,slide){
    for(let part=element;part;part=part.parentElement){
      if(part.hasAttribute(name)){const value=Number(part.getAttribute(name));return Number.isFinite(value)&&value>=0?value:fallback;}
      if(part===slide)break;
    }
    return fallback;
  }
  /** Restore the exact authored value, including an originally absent or empty attribute. */
  function restoreAttribute(element,name,value){if(value===null)element.removeAttribute(name);else element.setAttribute(name,value);}
  /** Respect every enclosing reveal, including nested builds with later outer steps. */
  function animationStep(element,slide){
    let step=0;
    for(let part=element;part;part=part.parentElement){
      if(part.hasAttribute('data-build'))step=Math.max(step,Math.min(50,Math.max(1,Math.floor(Number(part.getAttribute('data-build')))||1)));
      if(part===slide)break;
    }
    return step;
  }
  /** Infer decimal precision without losing fractional targets written in exponent notation. */
  function countDecimals(value){
    const [mantissa,exponent='0']=String(value).toLowerCase().split('e');
    return Math.max(0,Math.min(20,(mantissa.split('.')[1]?.length||0)-(Number(exponent)||0)));
  }
  /** Keep counters text-only and restore the author's exact final typography. */
  function counterOptions(element,locale='en'){
    const raw=element.getAttribute('data-count-to'),target=Number(raw);
    if(raw===null||raw.trim()===''||!Number.isFinite(target)||element.childElementCount)return null;
    const rawFrom=element.getAttribute('data-count-from'),from=rawFrom===null?0:Number(rawFrom);
    const rawDecimals=element.getAttribute('data-count-decimals'),decimals=rawDecimals===null?countDecimals(raw):Math.max(0,Math.min(20,Math.floor(Number(rawDecimals))||0));
    const options={minimumFractionDigits:decimals,maximumFractionDigits:decimals};
    const prefix=element.getAttribute('data-count-prefix')||'',suffix=element.getAttribute('data-count-suffix')||'';
    let formatter;try{formatter=new Intl.NumberFormat(locale||'en',options);}catch{formatter=new Intl.NumberFormat('en',options);}
    return {target,from:Number.isFinite(from)?from:0,final:element.textContent,format:value=>`${prefix}${formatter.format(Object.is(value,-0)?0:value)}${suffix}`};
  }
  /** Reveal each bar in its own geometry box without changing author transforms or layout. */
  function growthClip(progress,svg=false,reverse=false){
    const clipped=(1-Math.max(0,Math.min(1,progress)))*100;
    return `inset(0 ${reverse?'0 0 '+clipped+'%':clipped+'% 0 0'})${svg?' fill-box':''}`;
  }
  /** Retain one cancellable animation loop per slide and replay only newly activated builds. */
  class BuildAnimations {
    constructor(slide,{now=()=>performance.now(),requestFrame=callback=>requestAnimationFrame(callback),cancelFrame=id=>cancelAnimationFrame(id),reducedMotion=()=>false,computedStyle=element=>element.ownerDocument?.defaultView?.getComputedStyle(element),locale=slide.ownerDocument?.documentElement?.lang||'en'}={}){
      this.slide=slide;this.now=now;this.requestFrame=requestFrame;this.cancelFrame=cancelFrame;this.reducedMotion=reducedMotion;this.frame=null;this.build=true;this.disposed=false;this.printing=null;this.initial=true;
      this.parts=[...slide.querySelectorAll(`${revealGroups},[data-animate-grow="x"],[data-animate-grow="x-reverse"],[data-count-to]`)].map(element=>{
        const clip=element.style.getPropertyValue('clip-path'),priority=element.style.getPropertyPriority('clip-path');
        const authoredClip=[clip,element.getAttribute('clip-path'),computedStyle(element)?.clipPath].some(value=>value&&value!=='none');
        const direction=element.getAttribute('data-animate-grow');
        const grow=!authoredClip&&(direction==='x'||direction==='x-reverse')?direction:null;
        const counter=counterOptions(element,locale);
        return {element,step:animationStep(element,slide),build:element.hasAttribute('data-build')||element.hasAttribute('data-auto-reveal'),ariaHidden:element.getAttribute('aria-hidden'),inert:element.getAttribute('inert'),blur:element.getAttribute('data-reveal')==='blur',filter:element.style.getPropertyValue('filter'),filterPriority:element.style.getPropertyPriority('filter'),grow,counter,clip,priority,svg:element.namespaceURI==='http://www.w3.org/2000/svg',delay:animationTime(element,'data-animate-delay',0,slide),duration:grow||counter?animationTime(element,'data-animate-duration',800,slide):0,active:false,started:0,done:false};
      });
      this.buildParts=new Map(this.parts.filter(part=>part.build).map(part=>[part.element,part]));
      this.focusParts=[...slide.querySelectorAll('a,area,button,input,select,textarea,iframe,object,embed,audio[controls],video[controls],summary,[tabindex],[contenteditable],[focusable]')].filter(element=>element.closest(revealGroups)).map(element=>({element,tabindex:element.getAttribute('tabindex'),focusable:element.getAttribute('focusable'),svg:element.namespaceURI==='http://www.w3.org/2000/svg'}));
      this.focusGuard=event=>{if(this.build&&this.printing===null&&event.target?.closest?.(hiddenGroups))this.releaseFocus(event.target);};
      slide.addEventListener('focusin',this.focusGuard,true);
    }
    /** Restore author styles instead of leaving an inline clipping override in final views. */
    restore(part){
      if(part.grow){if(part.clip)part.element.style.setProperty('clip-path',part.clip,part.priority);else part.element.style.removeProperty('clip-path');}
      if(part.counter)part.element.textContent=part.counter.final;
    }
    /** Keep future content inaccessible and restore each exact authored accessibility value. */
    accessibility(final=false){
      const live=!final&&this.build;
      const focused=this.slide.ownerDocument?.activeElement;
      if(live&&focused&&this.slide.contains(focused)&&focused.closest(hiddenGroups))this.releaseFocus(focused);
      for(const part of this.parts){
        const hidden=live&&!!part.element.closest(hiddenGroups);
        if(hidden)part.element.setAttribute('aria-hidden','true');else restoreAttribute(part.element,'aria-hidden',part.ariaHidden);
        if(part.build){if(hidden)part.element.setAttribute('inert','');else restoreAttribute(part.element,'inert',part.inert);}
        if(part.blur){
          if(hidden)part.element.style.setProperty('filter','blur(var(--build-blur,10px))','important');
          else if(part.filter)part.element.style.setProperty('filter',part.filter,part.filterPriority);
          else part.element.style.removeProperty('filter');
        }
      }
      for(const part of this.focusParts){
        const hidden=live&&!!part.element.closest(hiddenGroups);
        if(hidden){part.element.setAttribute('tabindex','-1');if(part.svg)part.element.setAttribute('focusable','false');}
        else{restoreAttribute(part.element,'tabindex',part.tabindex);if(part.svg)restoreAttribute(part.element,'focusable',part.focusable);}
      }
    }
    /** Remove existing hidden focus, including SVG focus when an inert implementation is HTML-only. */
    releaseFocus(element){
      element.blur?.();
      if(this.slide.ownerDocument?.activeElement!==element)return;
      const host=this.slide.parentElement;if(!host)return;
      const tabindex=host.getAttribute('tabindex');host.setAttribute('tabindex','-1');host.focus?.({preventScroll:true});restoreAttribute(host,'tabindex',tabindex);
    }
    /** Draw an intermediate value, keeping layout and author transforms untouched. */
    paint(part,progress){
      if(part.grow)part.element.style.setProperty('clip-path',growthClip(progress,part.svg,part.grow==='x-reverse'),'important');
      if(part.counter)part.element.textContent=part.counter.format(part.counter.from*(1-progress)+part.counter.target*progress);
    }
    /** Wait only for enclosing builds' remaining delays, measured from their own activation. */
    deadline(part){
      let deadline=part.started+part.delay;
      for(let element=part.element.parentElement;element;element=element.parentElement){
        const ancestor=this.buildParts.get(element);
        if(ancestor?.active)deadline=Math.max(deadline,ancestor.started+ancestor.delay);
        if(element===this.slide)break;
      }
      return deadline;
    }
    /** Cancel stale work before replacing or leaving a retained slide. */
    cancel(){if(this.frame!==null){this.cancelFrame(this.frame);this.frame=null;}}
    /** Dispose to a complete static state suitable for previews and printing. */
    dispose(){this.cancel();this.disposed=true;this.slide.removeEventListener('focusin',this.focusGuard,true);for(const part of this.parts){this.restore(part);part.element.classList.remove('unrevealed');}this.slide.classList.remove('build-mode');this.accessibility(true);}
    /** Print final values while preserving the live reveal and elapsed animation state. */
    beforePrint(){
      if(this.disposed||this.printing!==null)return;
      this.printing={started:this.now(),buildMode:this.slide.classList.contains('build-mode'),hidden:[...this.buildParts.values()].map(part=>[part,part.element.classList.contains('unrevealed')])};
      this.cancel();this.slide.classList.remove('build-mode');
      for(const part of this.parts){this.restore(part);if(part.build)part.element.classList.remove('unrevealed');}
      this.accessibility(true);
    }
    /** Resume in-flight animation after the print dialog without counting time spent there. */
    afterPrint(){
      if(this.disposed||this.printing===null)return;
      const snapshot=this.printing,now=this.now(),paused=now-snapshot.started;this.printing=null;
      this.slide.classList.toggle('build-mode',snapshot.buildMode);
      for(const [part,hidden] of snapshot.hidden)part.element.classList.toggle('unrevealed',hidden);
      for(const part of this.parts)if(part.active&&!part.done)part.started+=paused;
      this.draw(now);
    }
    /** Advance eligibility without restarting animations that are already running or complete. */
    update(revealed,{build=true,restart=false}={}){
      if(this.disposed)return;
      // Commit hidden state without animating when entering build mode.
      const changedMode=this.build!==build||restart;
      const transitions=build&&(this.initial||changedMode)?[...this.buildParts.values()].map(({element})=>({element,value:element.style.getPropertyValue('transition-property'),priority:element.style.getPropertyPriority('transition-property')})):[];
      for(const {element} of transitions)element.style.setProperty('transition-property','none','important');
      this.build=build;this.slide.classList.toggle('build-mode',build);
      const now=this.now();
      for(const part of this.parts){
        if(changedMode){part.active=false;part.done=false;}
        const eligible=!build||part.step<=revealed;
        if(!eligible){part.active=false;part.done=false;this.restore(part);if(part.build)part.element.classList.add('unrevealed');continue;}
        if(!part.active){part.active=true;part.done=false;part.started=now;}
      }
      this.draw(now);
      if(transitions.length){
        void this.slide.offsetWidth;
        for(const {element,value,priority} of transitions){if(value)element.style.setProperty('transition-property',value,priority);else element.style.removeProperty('transition-property');}
      }
      this.initial=false;
    }
    /** Use one timestamp for bar growth, counters and delayed results within a reveal. */
    draw(now){
      if(this.disposed||this.printing!==null)return;
      this.cancel();let pending=false;
      const immediate=!this.build||this.reducedMotion();
      for(const part of this.parts){
        if(!part.active||part.done)continue;
        const deadline=this.deadline(part),waiting=!immediate&&now<deadline;
        if(part.build)part.element.classList.toggle('unrevealed',waiting);
        if(waiting){if(part.element.closest('[data-reveal="blur"].unrevealed'))this.restore(part);else this.paint(part,0);pending=true;continue;}
        const progress=immediate||part.duration===0?1:Math.max(0,Math.min(1,(now-deadline)/part.duration));
        if(progress===1){this.restore(part);part.done=true;continue;}
        this.paint(part,progress);
        pending=true;
      }
      this.accessibility();
      if(pending)this.frame=this.requestFrame(()=>{this.frame=null;this.draw(this.now());});
    }
  }
  /** Run a small capability bridge inside the opaque custom document before authored code. */
  function interactiveClient(context,token){
    'use strict';
    const send=(type,values={})=>parent.postMessage({type,token,...values},'*');
    let pendingState=context.state,step=0,steps=0;
    let commands=Promise.resolve();
    function remember(value){
      pendingState=value;
      if(Number.isInteger(value?.step))step=Math.max(0,Math.min(steps,value.step));
    }
    function withStep(value){
      return {...(pendingState&&typeof pendingState==='object'?pendingState:{}),step:value};
    }
    async function setState(value,options={}){
      remember(value);
      if(typeof window.artifactStudioSetState==='function')await window.artifactStudioSetState(value,options);
    }
    async function advance(direction){
      if(typeof window.artifactStudioAdvance==='function')return await window.artifactStudioAdvance(direction)===true;
      const next=step+direction;
      if(next<0||next>steps||typeof window.artifactStudioSetState!=='function')return false;
      await setState(withStep(next),{animate:true});
      send('interactive-state',{state:withStep(step)});
      return true;
    }
    window.artifactStudio={
      emitState(value){
        try{
          const text=JSON.stringify(value);
          if(text.length>65536)return;
          remember(JSON.parse(text));
          send('interactive-state',{state:pendingState});
        }catch{}
      },
      context:Object.freeze({...context,state:undefined})
    };
    window.addEventListener('message',event=>{
      if(event.source!==parent||event.data?.token!==token)return;
      if(event.data.type==='interactive-step'){
        const {id,direction}=event.data;
        if(![-1,1].includes(direction))return;
        commands=commands.then(async()=>{
          try{send('interactive-step-result',{id,consumed:await advance(direction)});}
          catch{send('interactive-step-result',{id,error:true});}
        });
        return;
      }
      if(event.data.type==='interactive-host-key'){
        const key=new KeyboardEvent('keydown',{...event.data.key,bubbles:true,cancelable:true});
        document.body.dispatchEvent(key);
        return;
      }
      if(event.data.type!=='interactive-apply-state')return;
      void setState(event.data.state);
    });
    window.addEventListener('keydown',event=>{
      const editing=!!event.target.closest?.('textarea,input,select,[contenteditable]'),control=!!event.target.closest?.('button,a,[role="button"]');
      if(event.ctrlKey||event.metaKey||event.altKey||editing&&event.key!=='Escape')return;
      queueMicrotask(()=>{if(event.key!=='Escape'&&event.defaultPrevented)return;send('interactive-key',{key:event.key,repeat:event.repeat,isComposing:event.isComposing,editing,control});});
    });
    window.addEventListener('click',event=>{
      if(event.button||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||event.target.closest?.('a,button,input,textarea,select,video,audio,[contenteditable],[role="button"]'))return;
      queueMicrotask(()=>{if(!event.defaultPrevented)send('interactive-click');});
    });
    window.addEventListener('DOMContentLoaded',async()=>{
      try{
        await document.fonts.ready;
        await Promise.all([...document.images].map(image=>image.decode().catch(()=>{})));
        if(window.artifactStudioReady)await window.artifactStudioReady;
        const count=Number(document.querySelector('[data-steps]')?.getAttribute('data-steps'));
        steps=Number.isInteger(count)?Math.max(0,Math.min(50,count)):0;
        const capture=context.mode==='capture'||context.mode==='print';
        const requested=Number.isInteger(context.stage);
        const seekable=steps>0&&typeof window.artifactStudioSetState==='function';
        if(requested&&context.stage>0&&(!seekable||context.stage>steps))throw new Error('Unavailable slide step');
        if(seekable&&requested){
          // A legacy capture hook may infer a different step from elapsed time.
          await setState(withStep(context.stage),context);
          if(capture){
            for(const animation of document.getAnimations()){
              animation.pause();
              animation.currentTime=context.elapsed_ms;
            }
          }
        }else{
          if(context.enterFinal&&seekable)pendingState=withStep(steps);
          if(pendingState!==undefined)await setState(pendingState);
          if(capture&&typeof window.artifactStudioCapture==='function')await window.artifactStudioCapture(context);
          else if(capture&&context.final&&seekable)await setState(withStep(steps),context);
        }
        send('interactive-ready',{steps,step,seekable:typeof window.artifactStudioSetState==='function'});
      }catch{send('interactive-error');}
    },{once:true});
  }
  /** Keep authored frame navigation behind an independent restrictive parent policy. */
  function interactiveHost(config,clientSource){
    'use strict';
    const frame=document.createElement('iframe');frame.sandbox='allow-scripts';frame.title='Interactive slide';frame.style='display:block;border:0;width:100vw;height:100vh';document.body.append(frame);
    const allowed=['interactive-ready','interactive-error','interactive-key','interactive-click','interactive-state','interactive-step-result'];
    window.addEventListener('message',event=>{
      if(event.source===frame.contentWindow&&event.origin==='null'&&event.data?.token===config.token&&allowed.includes(event.data.type)){parent.postMessage(event.data,'*');return;}
      if(event.source===parent&&event.data?.token===config.token&&
        ['interactive-apply-state','interactive-host-key','interactive-step'].includes(event.data.type))frame.contentWindow.postMessage(event.data,'*');
    });
    const context={mode:config.mode,elapsed_ms:config.elapsed_ms,final:config.final,reduced_motion:config.reduced_motion,state:config.state,stage:config.stage,enterFinal:config.enterFinal};
    const boot='('+clientSource+')('+JSON.stringify(context)+','+JSON.stringify(config.token)+')';
    const policy=document.querySelector('meta[http-equiv="Content-Security-Policy"]').content;
    frame.srcdoc='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy.replaceAll('"','&quot;')+'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}</style><script>'+boot.replace(/<\/script/gi,'<\\/script')+'<'+ '/script></head><body>'+config.content+'</body></html>';
  }
  /** Construct nested opaque sandboxes; no authored code executes in the workspace document. */
  function interactiveDocument(content,{mode='presentation',elapsed_ms=0,final=false,reduced_motion=false,token='',state,stage=null,enterFinal=false}={}){
    const policy="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src about:; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
    const config=JSON.stringify({content,mode,elapsed_ms,final,reduced_motion,token,state,stage,enterFinal}).replace(/</g,'\\u003c');
    const host='('+interactiveHost.toString()+')('+config+','+JSON.stringify(interactiveClient.toString()).replace(/</g,'\\u003c')+')';
    return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}</style></head><body><script>'+host+'<'+ '/script></body></html>';
  }
  /** Accept capabilities only from the exact opaque sandbox created for this slide. */
  function interactiveMessage(event,frame,token){return event.source===frame.contentWindow&&event.origin==='null'&&event.data?.token===token&&['interactive-ready','interactive-error','interactive-key','interactive-click','interactive-state','interactive-step-result'].includes(event.data?.type);}
  /** Mount custom content without exposing the workspace, private notes or host JavaScript. */
  function mountInteractive(element,content,{onKey=()=>{},onClick=()=>{},onState=()=>{},...options}={}){
    const doc=element.ownerDocument,view=doc.defaultView;
    if(view.getComputedStyle(element).position==='static')element.style.position='relative';
    const frame=doc.createElement('iframe'),token=Array.from(view.crypto.getRandomValues(new Uint8Array(16)),value=>value.toString(16).padStart(2,'0')).join('');
    frame.setAttribute('sandbox','allow-scripts');frame.setAttribute('allow',"camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'");frame.title='Interactive slide';frame.style='position:absolute;inset:0;width:100%;height:100%;border:0;background:white';
    const fallback=[...element.children].filter(child=>child.classList.contains('slide')).map(child=>({child,inert:child.inert,aria:child.getAttribute('aria-hidden'),visibility:child.style.visibility}));
    for(const {child} of fallback){child.inert=true;child.setAttribute('aria-hidden','true');child.style.visibility='hidden';}
    let settle,settled=false,commandId=0;const commands=new Map();
    const ready=new Promise((resolve,reject)=>{settle={resolve,reject};});
    const timeout=view.setTimeout(()=>{if(!settled){settled=true;settle.reject(new Error('Interactive slide did not become ready.'));}},15000);
    function receive(event){
      if(!interactiveMessage(event,frame,token))return;
      const data=event.data;
      if(data.type==='interactive-step-result'){
        const command=commands.get(data.id);if(!command)return;commands.delete(data.id);view.clearTimeout(command.timer);
        if(data.error)command.reject(new Error('Interactive slide step failed.'));else command.resolve(data);
        return;
      }
      if(data.type==='interactive-key'&&typeof data.key==='string'&&data.key.length<40){onKey(data);return;}
      if(data.type==='interactive-click'){onClick();return;}
      if(data.type==='interactive-state'){try{if(JSON.stringify(data.state).length<=65536)onState(data.state);}catch{}return;}
      if(settled)return;
      settled=true;view.clearTimeout(timeout);
      if(data.type==='interactive-ready')settle.resolve({steps:data.steps,step:data.step,seekable:data.seekable});else settle.reject(new Error('Interactive slide initialization failed.'));
    }
    view.addEventListener('message',receive);frame.srcdoc=interactiveDocument(content,{...options,token});element.append(frame);
    const post=(type,data)=>frame.contentWindow?.postMessage({type,token,...data},'*');
    const command=data=>new Promise((resolve,reject)=>{
      const id=++commandId,timer=view.setTimeout(()=>{commands.delete(id);reject(new Error('Interactive slide step timed out.'));},15000);
      commands.set(id,{resolve,reject,timer});post('interactive-step',{...data,id});
    });
    return {
      frame,ready,
      forwardKey:key=>post('interactive-host-key',{key}),
      advance:direction=>command({direction}),
      updateState:state=>post('interactive-apply-state',{state}),
      dispose(){
        view.clearTimeout(timeout);view.removeEventListener('message',receive);frame.remove();
        for(const item of commands.values()){
          view.clearTimeout(item.timer);
          item.reject(new Error('Interactive preview was closed.'));
        }
        commands.clear();
        for(const {child,inert,aria,visibility} of fallback){
          child.inert=inert;
          if(aria===null)child.removeAttribute('aria-hidden');else child.setAttribute('aria-hidden',aria);
          child.style.visibility=visibility;
        }
        if(!settled){settled=true;settle.reject(new Error('Interactive preview was closed.'));}
      }
    };
  }
  /** Load Studio-only rendering code alongside the exact immutable preview. */
  async function loadAlternative(reference,deck,workspacePrefix,workspaceDeck){
    const id=/^([a-z0-9][a-z0-9-]{0,79})\/([a-f0-9]{32})(?:\/([a-f0-9]{64}))?$/.exec(reference);
    if(!id||!workspaceDeck||!deck.slides.some(slide=>slide.id===id[1]))throw new Error('Invalid alternative.');
    const [,slideId,option,context]=id,kind=context?'element-alternatives':'designs';
    const path=`${workspacePrefix}/api/decks/${encodeURIComponent(workspaceDeck)}/slides/${slideId}/${kind}/${option}/preview`;
    const [{readAlternative},response]=await Promise.all([
      import('/runtime/alternative.js'),
      fetch(path+(context?`?context_hash=${context}`:''),{redirect:'error'}),
    ]);
    return readAlternative(response,slideId,buildCount);
  }
  if(typeof module!=='undefined')module.exports={interactiveDocument,interactiveMessage,PresentationClock,nextState,nextBuildState,buildCount,shownIndices,updateProgressRail,startIndex,duration,keyAction,animationTime,animationStep,countDecimals,counterOptions,growthClip,BuildAnimations};
  if(typeof document==='undefined')return;
  window.ArtifactStudioInteractive={interactiveDocument,interactiveMessage,mount:mountInteractive};
  if(document.documentElement.dataset.capture==='slide'||document.currentScript?.hasAttribute('data-builds-only')){
    window.ArtifactStudioBuilds={BuildAnimations,buildCount};
    return;
  }

  if(!document.getElementById('slideshow-styles')){const runtimeStyles=document.createElement('link');runtimeStyles.rel='stylesheet';runtimeStyles.href=new URL('slideshow.css',document.currentScript?.src||location.href).href;document.head.append(runtimeStyles);}

  const deck=JSON.parse(document.getElementById('deck-data').textContent);
  const canvasSource=deck.id?.startsWith('pptx-')
    ? deck.slides.find(slide=>slide.html?.includes('data-pptx-width=')) : deck.slides[0];
  const dimensionProbe=document.createElement('template');dimensionProbe.innerHTML=canvasSource?.html||'';
  const dimensionSlide=dimensionProbe.content.querySelector('.slide[data-pptx-width][data-pptx-height]');
  const pptxWidth=Number(dimensionSlide?.dataset.pptxWidth),pptxHeight=Number(dimensionSlide?.dataset.pptxHeight);
  const canvasHeight=Number.isFinite(pptxWidth)&&Number.isFinite(pptxHeight)&&pptxWidth>0&&pptxHeight>0&&pptxHeight/pptxWidth>=.1&&pptxHeight/pptxWidth<=4?1600*pptxHeight/pptxWidth:900;
  document.documentElement.style.setProperty('--slide-ratio',String(1600/canvasHeight));
  document.documentElement.style.setProperty('--slide-height',`${canvasHeight}px`);
  const $=id=>document.getElementById(id);
  document.title=deck.title;document.querySelector('.deck-title').textContent=deck.title;
  const {button:iconButton}=window.SlideIcons;
  const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const query=new URLSearchParams(location.search),isAudience=query.get('audience')==='1';
  const embedded=query.get('workspace')==='1'&&window.parent!==window&&!isAudience;
  const hostMessage=(action,extra={})=>{if(embedded)window.parent.postMessage({type:'artifact-studio:presentation',action,slide_id:deck.slides[current]?.id,...extra},location.origin);};
  const direct=query.get('present')==='1'||isAudience||document.documentElement.dataset.export==='audience';
  const workspaceRoute=location.pathname.match(/^(\/workspaces\/[0-9a-f]{24})?\/decks\/([^/]+)\//);
  const workspacePrefix=workspaceRoute?.[1]||'',workspaceDeck=workspaceRoute?.[2];
  let alternative=null;
  if(workspaceDeck&&document.documentElement.dataset.export!=='audience'&&query.has('alternative')){
    try{alternative=await loadAlternative(query.get('alternative'),deck,workspacePrefix,workspaceDeck);}
    catch{
      $('message').textContent='Couldn’t load this alternative. Reopen it in the editor and try Present again.';
      if(embedded)window.parent.postMessage({type:'artifact-studio:presentation',action:'alternative-error'},location.origin);
      return;
    }
  }
  const alternativeFor=slide=>slide&&slide.id===alternative?.slideId?alternative:null;
  const channelName=query.get('channel')||`slides-${crypto.randomUUID()}`;
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel(channelName):null;
  const clock=new PresentationClock();
  const expectedNotes=new Map(deck.slides.map(slide=>[slide.id,slide.notes]));
  const expectedNoteVersions=new Map(deck.slides.map(slide=>[slide.id,slide.notes_revision??0]));
  const noteDrafts=new Map(),saving=new Map();
  const noteKey=`artifact-studio:presenter-notes:${workspacePrefix ? workspacePrefix+':' : ''}${document.documentElement.dataset.noteOwner ? document.documentElement.dataset.noteOwner+':' : ''}${deck.id}`;
  /** Resolve only named slide fragments, including percent-encoded links. */
  function slideFromHash(){
    let id;
    try{id=decodeURIComponent(location.hash.slice(1));}catch{return -1;}
    return deck.slides.findIndex(slide=>slide.id===id);
  }
  const requested=slideFromHash();
  const initial=startIndex(deck.slides,Math.max(0,requested));
  let current=isAudience&&requested>=0?requested:direct?Math.max(0,initial):Math.max(0,requested);
  let emptyShow=direct&&initial<0&&!(isAudience&&requested>=0);
  let revealed=0,mode=direct?'single':'preview',active=direct,blackout=false,laser=false;
  let audienceWindow=null,screenDetails=null,selectedScreen=null,noteTimer,lastWheel=0,lastPointer=0;
  let filmSignature='',stageSignature='',notesSlide=null;
  const thumbnailSignatures=new WeakMap();
  let presenterVoice=null,presenterVoiceLoading=null,notesGeneration=0;
  const noteVoiceHandles=new Map();
  const slideSources=new WeakMap(),interactiveInstances=new Map(),interactiveStates=new Map();
  const interactiveSteps=new WeakMap();
  let enteringInteractiveFromNext=false,navigationQueue=Promise.resolve();
  const slideAnimations=new Map(),motionPreference=window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let motionOverride=query.get('motion')==='1';
  const reducedMotion=()=>!!motionPreference?.matches&&!motionOverride;
  let ending=false,leavingFullscreen=false;

  if(direct)document.body.classList.add(isAudience?'audience-only':'single-screen');
  $('presenter-view').innerHTML=`
    <header class="presenter-top"><button id="end-presentation">End</button><span id="display-status" role="status" hidden></span><label class="presenter-layout-picker">Layout
      <select id="presenter-layout" aria-label="Presenter layout">
        <option value="classic">Classic</option>
        <option value="notes">Large notes</option>
        <option value="split">Side by side</option>
      </select>
    </label><div class="display-tools"><select id="screen-choice" aria-label="Audience display" hidden></select><button id="open-audience">Open audience window</button><button id="swap-displays" hidden></button></div><button id="presenter-fullscreen"></button></header><div id="slide-announcement" class="presenter-announcement" aria-live="polite" aria-atomic="true"></div>
    <div class="presenter-workspace"><section class="presenter-main"><div class="presenter-time"><div class="timer-controls"><time id="elapsed">00:00</time><button id="pause-timer"></button><button id="reset-timer"></button></div><time id="wall-clock"></time></div><div class="stage-slot" id="presenter-current"></div><footer class="presenter-nav"><div><button id="laser-button"></button><button id="blackout-button"></button><button id="audience-view-button"></button></div><div><button id="presenter-previous"></button><span id="presenter-counter"></span><button id="presenter-next-button"></button></div></footer></section>
    <section class="presenter-side"><h2>Next slide</h2><div class="stage-slot" id="presenter-next"></div><div class="presenter-notes-pane"><div class="presenter-notes-heading"><h2>Notes</h2><span id="presenter-note-status" role="status"></span><button id="save-presenter-notes"></button></div><textarea id="presenter-notes" aria-label="Speaker notes" placeholder="Add context you want to mention…"></textarea><div class="note-size-controls"><button id="notes-smaller"></button><button id="notes-larger"></button></div></div></section></div>
    <nav id="presenter-filmstrip" class="presenter-filmstrip" aria-label="All slides"></nav>`;
  const controls=document.createElement('div');controls.className='single-controls';controls.innerHTML='<button id="single-previous"></button><span id="single-counter"></span><button id="single-next"></button><button id="all-slides-button"></button><button id="single-blackout"></button><button id="show-presenter"></button><button id="single-fullscreen"></button><button id="exit-slideshow"></button>';document.body.append(controls);
  const motionButton=document.createElement('button');motionButton.id='motion-setting';motionButton.type='button';motionButton.hidden=true;document.body.append(motionButton);
  const overview=document.createElement('dialog');overview.id='all-slides-dialog';overview.innerHTML='<header><h2>All slides</h2><button id="close-all-slides"></button></header><div id="all-slides-grid"></div>';document.body.append(overview);
  /** Size newly visible canvases before popup focus can delay resize delivery. */
  function fitCanvas(element){const {width,height}=element.getBoundingClientRect();element.style.setProperty('--slide-scale',String(Math.min(width/1600,height/canvasHeight)));}
  const canvasObserver=new ResizeObserver(entries=>{for(const entry of entries)fitCanvas(entry.target);});
  for(const slot of document.querySelectorAll('.stage-slot'))canvasObserver.observe(slot);
  const pointer=document.createElement('div');pointer.className='laser-pointer';pointer.hidden=true;$('stage').append(pointer);
  const nextHeading=$('presenter-next').previousElementSibling;
  const revealCue=document.createElement('span');
  revealCue.className='presenter-reveal-cue';
  $('presenter-counter').after(revealCue);
  for(const [id,icon,label,show] of [
    ['previous','left','Previous slide',false],['next','right','Next slide',false],['notes-button','notes','Notes',false],['sources-button','sources','Sources',false],['present-button','present','Present',true],['audience-fullscreen','fullscreen','Fullscreen',false],
    ['end-presentation','close','End',true],['open-audience','present','Open audience window',true],['swap-displays','swap','Swap displays',false],['presenter-fullscreen','fullscreen','Fullscreen',false],
    ['pause-timer','pause','Pause timer',false],['reset-timer','refresh','Reset timer',false],['laser-button','cursor','Laser pointer',false],['blackout-button','eye','Black screen',false],['audience-view-button','slides','Audience view',false],
    ['presenter-previous','left','Previous slide',false],['presenter-next-button','right','Next slide',false],['save-presenter-notes','save','Save notes',false],['notes-smaller','minus','Smaller notes',false],['notes-larger','plus','Larger notes',false],
    ['single-previous','left','Previous slide',false],['single-next','right','Next slide',false],['single-blackout','eye','Black screen',false],['show-presenter','present','Presenter view',false],['single-fullscreen','fullscreen','Fullscreen',false],['exit-slideshow','close','End presentation',false],
    ['all-slides-button','grid','See all slides',false],['close-all-slides','close','Close',false]
  ])iconButton($(id),icon,label,show);
  document.querySelectorAll('[data-close]').forEach(button=>iconButton(button,'close','Close',false));
  for(const id of ['presenter-notes','notes-text'])$(id).maxLength=20000;
  /** Hosted private notes can share dictation; portable/audience documents stay self-contained. */
  function loadPresenterVoice(){
    if(isAudience||document.documentElement.dataset.export==='audience'||!/^https?:$/.test(location.protocol)||workspaceDeck!==deck.id)return Promise.resolve();
    if(presenterVoiceLoading)return presenterVoiceLoading;
    presenterVoiceLoading=new Promise(resolve=>{
      const script=document.createElement('script');script.src='/web/voice-input.js';
      script.onerror=()=>{script.remove();resolve();};
      script.onload=()=>{
        if(!window.SlideVoice){resolve();return;}
        const style=document.createElement('link');style.rel='stylesheet';style.href='/web/voice-input.css';document.head.append(style);
        presenterVoice=window.SlideVoice.create({discover:false});
        for(const id of ['presenter-notes','notes-text']){
          const input=$(id);
          noteVoiceHandles.set(id,presenterVoice.register(input,{
            capture:()=>({slide_id:deck.slides[current].id,generation:notesGeneration,value:input.value,start:input.selectionStart,end:input.selectionEnd}),
            available:context=>!ending&&!emptyShow&&context.slide_id===deck.slides[current].id&&context.generation===notesGeneration&&!input.disabled&&!!input.getClientRects().length&&!input.closest('[hidden],dialog:not([open])'),
            insert:(text,context)=>window.SlideVoice.insertText(input,text,context,document)
          }));
        }
        resolve();
      };
      document.head.append(script);
    });
    return presenterVoiceLoading;
  }
  if(!isAudience){try{const saved=JSON.parse(localStorage.getItem(noteKey)||'{}');for(const [id,value] of Object.entries(saved)){if(value&&typeof value.notes==='string'&&typeof value.expected==='string')noteDrafts.set(id,value);}}catch{}}
  for(const [id,draft] of noteDrafts){
    const slide=deck.slides.find(item=>item.id===id);if(!slide){noteDrafts.delete(id);continue;}
    if(draft.pending!==undefined&&draft.pending===slide.notes){draft.expected=slide.notes;draft.version=String(slide.notes_revision??0);delete draft.pending;}
    else if(draft.version===undefined&&draft.expected===slide.notes)draft.version=String(slide.notes_revision??0);
  }
  if(noteDrafts.size)setTimeout(()=>{for(const id of noteDrafts.keys())void saveNotes(id);},0);
  const presenterLayout=$('presenter-layout');
  function selectLayout(layout){
    presenterLayout.value=layout;
    $('presenter-view').dataset.layout=layout;
    if(mode==='presenter')updateRevealCue();
    for(const slot of [$('presenter-current'),$('presenter-next')])fitCanvas(slot);
  }
  presenterLayout.addEventListener('change',()=>selectLayout(presenterLayout.value));
  presenterLayout.addEventListener('keydown',event=>{
    if(event.altKey||event.metaKey||event.ctrlKey||event.shiftKey)return;
    const index=presenterLayout.selectedIndex;
    const last=presenterLayout.options.length-1;
    const next={ArrowDown:Math.min(last,index+1),ArrowUp:Math.max(0,index-1),Home:0,End:last}[event.key];
    if(!Number.isInteger(next))return;
    event.preventDefault();
    selectLayout(presenterLayout.options[next].value);
  });
  selectLayout('classic');
  let noteFont=22;

  /** Keep unfinished notes attached to their original slide and concurrency baseline. */
  function persistNotes(){if(isAudience)return;try{if(noteDrafts.size)localStorage.setItem(noteKey,JSON.stringify(Object.fromEntries(noteDrafts)));else localStorage.removeItem(noteKey);}catch{}}
  function noteValue(index=current){const slide=deck.slides[index];return noteDrafts.get(slide?.id)?.notes??slide?.notes??'';}
  function noteStatus(message=''){$('presenter-note-status').textContent=message;$('message').textContent=message;}
  function displayStatus(message=''){if(isAudience)return;const status=$('display-status');status.textContent=message;status.hidden=!message;}
  function editNotes(value){if(isAudience)return;const slide=deck.slides[current];noteDrafts.set(slide.id,{notes:value,expected:noteDrafts.get(slide.id)?.expected??expectedNotes.get(slide.id),version:noteDrafts.get(slide.id)?.version??String(expectedNoteVersions.get(slide.id)),pending:noteDrafts.get(slide.id)?.pending});persistNotes();noteStatus('Saving…');clearTimeout(noteTimer);noteTimer=setTimeout(()=>saveNotes(slide.id),700);}
  /** Save a captured slide ID, retaining failed or concurrently edited drafts. */
  function saveNotes(id=deck.slides[current].id){
    if(isAudience||!noteDrafts.has(id))return Promise.resolve();
    if(saving.has(id))return saving.get(id);
    const task=Promise.resolve().then(async()=>{
      const draft={...noteDrafts.get(id)};let saved=false,version=expectedNoteVersions.get(id);
      noteDrafts.get(id).pending=draft.notes;persistNotes();
      if(deck.slides[current].id===id)noteStatus('Saving…');
      try{
        if(workspaceDeck){const body=JSON.stringify({notes:draft.notes,expected_notes:draft.expected,expected_revision:draft.version===undefined?undefined:Number(draft.version)});const response=await fetch(`${workspacePrefix}/api/decks/${workspaceDeck}/slides/${id}/notes`,{method:'POST',keepalive:new TextEncoder().encode(body).length<60000,headers:{'Content-Type':'application/json'},body});const receipt=await response.json();if(!response.ok)throw new Error(receipt.detail||'Notes could not be saved.');version=receipt.notes_revision;}
        else{const stored=JSON.parse(localStorage.getItem(`slide-notes-${deck.id}`)||'{}');stored[id]=draft.notes;localStorage.setItem(`slide-notes-${deck.id}`,JSON.stringify(stored));}
        const slide=deck.slides.find(slide=>slide.id===id);slide.notes=draft.notes;slide.notes_revision=version;expectedNotes.set(id,draft.notes);expectedNoteVersions.set(id,version);saved=true;
        if(noteDrafts.get(id)?.notes===draft.notes)noteDrafts.delete(id);else if(noteDrafts.has(id)){const pending=noteDrafts.get(id);pending.expected=draft.notes;pending.version=String(version);delete pending.pending;}
        persistNotes();if(deck.slides[current].id===id)noteStatus(noteDrafts.has(id)?'Unsaved':'Saved');
      }catch(error){if(deck.slides[current].id===id)noteStatus(`Not saved: ${error.message}`);}
      finally{saving.delete(id);}
      if(saved&&noteDrafts.has(id))await saveNotes(id);
    });
    saving.set(id,task);return task;
  }

  /** Update the audience from the presenter's frozen slide snapshot, excluding private notes. */
  function broadcast(content=false){if(isAudience)return;channel?.postMessage({kind:'state',current,revealed,blackout,emptyShow,motionOverride,...(content?{slides:deck.slides.map(({id,title,html,hidden,interactive_html})=>({id,title,html,hidden,interactive_html})),interactive_states:Object.fromEntries(interactiveStates)}:{})});}
  /** Share only author-emitted JSON state, independently of private presenter notes. */
  function interactiveState(id,state,origin=null,relay=true){
    try{if(JSON.stringify(state).length>65536||!deck.slides.some(slide=>slide.id===id))return;}catch{return;}
    interactiveStates.set(id,state);
    if(mode==='presenter'&&id===deck.slides[current]?.id)updateRevealCue();
    for(const [element,mounted] of interactiveInstances)if(element!==origin&&slideSources.get(element)?.index===deck.slides.findIndex(slide=>slide.id===id))mounted.updateState(state);
    if(relay)channel?.postMessage({kind:'interactive-state',slide_id:id,state});
  }
  function interactiveKey(data){const action=keyAction(data,{active,editing:!!data.editing,control:!!data.control});if(action==='end')void endPresentation();else if(action)navigate(action);}
  function buildsFor(slide){return alternativeFor(slide)?.steps??(slide?.interactive_html?0:buildCount(slide?.html||''));}
  /** Keep the system preference as the default and the override local to this talk. */
  function updateMotionButton(){
    motionButton.hidden=isAudience||!active||blackout||!motionPreference?.matches;
    if(motionButton.hidden)return;
    const presenterTop=$('end-presentation').parentElement;
    if(mode==='presenter'&&motionButton.parentElement!==presenterTop)$('end-presentation').after(motionButton);
    else if(mode!=='presenter'&&motionButton.parentElement!==document.body)document.body.append(motionButton);
    const status=motionOverride?'Animations on':'Reduced motion';
    if(motionButton.textContent.trim()!==status){
      iconButton(motionButton,motionOverride?'pause':'play',status,true);
      const label=motionOverride?'Animations on. Use system motion setting':'Reduced motion. Play slide animations';
      motionButton.setAttribute('aria-label',label);motionButton.title=label;
    }
  }
  function setMotionOverride(value){
    if(motionOverride===value)return;
    motionOverride=value;
    for(const animation of slideAnimations.values()){
      if(animation===slideAnimations.get($('presenter-next')))continue;
      animation.slide.classList.toggle('runtime-motion-on',value);
      animation.update(revealed,{build:animation.build,restart:value&&motionPreference?.matches&&revealed===0&&animation.build});
    }
    updateMotionButton();
  }
  motionButton.addEventListener('click',()=>{setMotionOverride(!motionOverride);broadcast();});
  function presentationAnimation(slide){
    slide.classList.toggle('runtime-motion-on',motionOverride);
    return new BuildAnimations(slide,{reducedMotion});
  }
  /** Keep the same slide DOM during builds so previously revealed chart lines stay still. */
  function putSlide(element,index,build=true,step=revealed){
    const preview=element.id==='presenter-next';
    const item=deck.slides[index],frozen=alternativeFor(item);
    const interactive=frozen?frozen.interactive:item?.interactive_html;
    const html=frozen?'':item?.html||`<article class="slide runtime-empty"><h1>${emptyShow?'No slides to present.':'End.'}</h1></article>`;
    const source=slideSources.get(element),changed=source?.html!==html||source?.index!==index||source?.interactive!==interactive;
    if(changed){
      clearSlide(element);element.innerHTML=`<div class="runtime-slide-canvas">${html}</div>`;
      slideSources.set(element,{html,index,interactive});
      if(frozen){
        const live=build&&!interactive,frame=frozen.frame(live);
        if(live){
          frame.style.visibility='hidden';
          frame.addEventListener('load',()=>{
            const doc=frame.contentDocument,slide=doc?.querySelector('#capture-stage .slide');
            if(!frame.isConnected||!slide)return;
            const animation=presentationAnimation(slide);
            slideAnimations.set(element,animation);animation.update(revealed);
            doc.addEventListener('keydown',presentationKey);
            doc.addEventListener('click',stageClick);
            doc.addEventListener('contextmenu',stageContextMenu);
            if(element.id==='stage')doc.addEventListener('wheel',stageWheel,{passive:false});
            if(element.id==='presenter-current'){
              slide.addEventListener('pointermove',pointAtSlide);
              slide.addEventListener('pointerleave',hidePointer);
            }
            doc.getElementById('pause-alternative').remove();frame.style.visibility='';
          },{once:true});
        }
        element.firstElementChild.append(frame);
      }
      if(interactive&&build&&!preview){
        const enterFinal=enteringInteractiveFromNext,mounted=mountInteractive(element.firstElementChild,interactive,{state:interactiveStates.get(item.id),enterFinal,onKey:interactiveKey,onClick:()=>{if(active&&!laser)navigate('next');},onState:state=>interactiveState(item.id,state,element)});
        mounted.ready.then(info=>{
          if(interactiveInstances.get(element)!==mounted)return;
          if(info.seekable&&element.id==='presenter-current'){
            interactiveSteps.set(mounted,info);
            updateRevealCue();
          }
          if(enterFinal&&info.steps>0&&info.seekable)interactiveState(item.id,{...(interactiveStates.get(item.id)||{}),step:info.step},element);
          else if(interactiveStates.has(item.id))mounted.updateState(interactiveStates.get(item.id));
        }).catch(()=>{});
        interactiveInstances.set(element,mounted);
      }
    }
    if(frozen){slideAnimations.get(element)?.update(revealed,{build});return;}
    const slide=element.querySelector('.slide');if(!slide)return;
    if(!slideAnimations.has(element))slideAnimations.set(element,preview?new BuildAnimations(slide,{reducedMotion:()=>true}):presentationAnimation(slide));
    slideAnimations.get(element).update(step,{build});
  }
  /** Show the next click in all private layouts, including the notes-only layout. */
  function updateRevealCue(){
    const slide=deck.slides[current],mounted=interactiveInstances.get($('presenter-current'));
    const info=interactiveSteps.get(mounted);
    const total=info?.steps??buildsFor(slide);
    const step=info?(interactiveStates.get(slide.id)?.step??info.step):revealed;
    const more=!emptyShow&&Number.isInteger(step)&&step>=0&&step<total;
    const cue=more?`Reveal ${step+1} of ${total}`:'';
    const preview=more&&!mounted&&!alternativeFor(slide);
    nextHeading.textContent=preview?cue:'Next slide';
    revealCue.textContent=cue;
    revealCue.hidden=!more||preview&&$('presenter-view').dataset.layout!=='notes';
    const next=$('presenter-next-button');
    next.title=cue||'Next slide';
    next.setAttribute('aria-label',next.title);
  }
  /** Hidden previews must not run a second copy of an interactive slide. */
  function clearSlide(element){
    const focused=document.activeElement;
    if(focused?.tagName==='IFRAME'&&element.contains(focused)){
      element.tabIndex=-1;element.focus({preventScroll:true});
    }
    interactiveInstances.get(element)?.dispose();interactiveInstances.delete(element);
    slideAnimations.get(element)?.dispose();slideAnimations.delete(element);
    slideSources.delete(element);element.replaceChildren();
  }
  /** Build thumbnail markup only when its presenter strip or overview is opened. */
  function renderThumbnails(container){
    const signature=JSON.stringify(deck.slides.map(({id,title,html,hidden})=>[id,title,html,hidden]));
    if(thumbnailSignatures.get(container)===signature)return;
    thumbnailSignatures.set(container,signature);
    for(const slot of container.querySelectorAll('.film-slide'))canvasObserver.unobserve(slot);
    container.innerHTML=deck.slides.map((slide,index)=>`<button data-index="${index}" class="${slide.hidden?'is-hidden':''}" aria-label="Slide ${index+1}: ${escape(slide.title)}${slide.hidden?' · Hidden':''}"><div class="film-slide"><div class="runtime-slide-canvas">${alternativeFor(slide)?'':slide.html}</div></div><span>${index+1}</span></button>`).join('');
    if(alternative){
      const index=deck.slides.findIndex(slide=>alternativeFor(slide));
      container.querySelector(`[data-index="${index}"] .runtime-slide-canvas`)?.append(alternative.frame());
    }
    for(const slot of container.querySelectorAll('.film-slide'))canvasObserver.observe(slot);
  }
  /** Preserve note input and thumbnail DOM while changing only slide-dependent content. */
  function render(){
    const hidden=active?deck.slides.map(slide=>slide.hidden):[],counts=deck.slides.map(buildsFor);
    const ahead=nextBuildState(current,counts[current],1,counts,hidden).current;
    const signature=`${mode}/${current}/${revealed}/${emptyShow}/${ahead}/${deck.slides[current]?.html}/${deck.slides[current]?.interactive_html}`;
    if(signature!==stageSignature){
      if(mode==='presenter'){
        clearSlide($('stage'));
        putSlide($('presenter-current'),emptyShow?-1:current);
        const previewBuild=!emptyShow&&revealed<counts[current]&&!alternativeFor(deck.slides[current]);
        const previewIndex=previewBuild?current:!emptyShow&&ahead!==current?ahead:-1;
        const previewSlide=deck.slides[previewIndex];
        const previewSteps=previewSlide&&!alternativeFor(previewSlide)&&!previewSlide.interactive_html;
        putSlide($('presenter-next'),previewIndex,!!previewSteps,previewBuild?revealed+1:0);
      }
      else{clearSlide($('presenter-current'));clearSlide($('presenter-next'));putSlide($('stage'),emptyShow?-1:current);}
      stageSignature=signature;
    }
    $('stage').classList.toggle('blacked-out',blackout);document.body.classList.toggle('blackout',blackout);
    const canvas=$('stage').querySelector('.runtime-slide-canvas');
    if(canvas){
      canvas.inert=blackout;
      if(blackout)canvas.setAttribute('aria-hidden','true');
      else canvas.removeAttribute('aria-hidden');
    }
    if(blackout)pointer.hidden=true;
    if(mode==='presenter')updateRevealCue();
    const count=emptyShow?`0 / ${shownIndices(deck.slides).length}`:`${current+1} / ${deck.slides.length}`;for(const id of ['counter','presenter-counter','single-counter'])$(id).textContent=count;
    if(!isAudience){const announcement=emptyShow?'No slides to present.':`Slide ${current+1} of ${deck.slides.length}: ${deck.slides[current].title}`;if($('slide-announcement').textContent!==announcement)$('slide-announcement').textContent=announcement;}
    const before=nextBuildState(current,revealed,-1,counts,hidden),after=nextBuildState(current,revealed,1,counts,hidden);
    const hasInteractive=active&&!emptyShow&&!!deck.slides[current]?.interactive_html;
    const atStart=emptyShow||!hasInteractive&&before.current===current&&before.revealed===revealed,atEnd=emptyShow||!hasInteractive&&after.current===current&&after.revealed===revealed;
    for(const id of ['previous','presenter-previous','single-previous'])$(id).disabled=atStart;
    for(const id of ['next','presenter-next-button','single-next'])$(id).disabled=atEnd;
    document.body.classList.toggle('single-screen',mode==='single'&&!isAudience);document.body.classList.toggle('presenter-mode',mode==='presenter');
    updateMotionButton();
    $('normal-view').hidden=mode==='presenter';$('presenter-view').hidden=mode!=='presenter';
    $('presenter-notes').disabled=emptyShow;
    if(notesSlide!==deck.slides[current].id||emptyShow){presenterVoice?.cancel();notesGeneration++;$('presenter-notes').value=emptyShow?'':noteValue();$('notes-text').value=emptyShow?'':noteValue();notesSlide=emptyShow?null:deck.slides[current].id;noteStatus(noteDrafts.has(notesSlide)?'Unsaved':'');}
    if(mode==='presenter')void loadPresenterVoice();else noteVoiceHandles.get('presenter-notes')?.cancel();
    for(const id of ['blackout-button','single-blackout'])$(id).setAttribute('aria-pressed',String(blackout));
    $('laser-button').setAttribute('aria-pressed',String(laser));
    const film=JSON.stringify(deck.slides.map(({id,title,hidden})=>[id,title,hidden]));
    if(film!==filmSignature){filmSignature=film;const shown=shownIndices(deck.slides);$('dots').style.setProperty('--slide-count',Math.max(1,shown.length));$('dots').innerHTML=shown.map((index,position)=>`<button aria-label="Slide ${index+1}: ${escape(deck.slides[index].title)}" title="${position+1} / ${shown.length} · ${escape(deck.slides[index].title)}" data-index="${index}"></button>`).join('');}
    if(mode==='presenter'){renderThumbnails($('presenter-filmstrip'));$('presenter-filmstrip').querySelectorAll('[data-index]').forEach(button=>button.setAttribute('aria-current',String(Number(button.dataset.index)===current)));}
    updateProgressRail($('dots'),current);
    history.replaceState(null,'',`${location.pathname}${location.search}${emptyShow?'':`#${deck.slides[current].id}`}`);
    iconButton($('present-button'),'present',active?'End':'Present',true);
    for(const slot of document.querySelectorAll(mode==='presenter'?'#presenter-view .stage-slot,#presenter-filmstrip .film-slide':'#stage'))fitCanvas(slot);
    hostMessage('state');
  }
  /** Route all audience commands to the presenter to keep one navigation authority. */
  function navigate(action,index){
    if(isAudience){channel?.postMessage({kind:'navigate',action,index});return;}
    if(presenterVoice?.isActive()){void presenterVoice.stop().then(()=>navigate(action,index));return;}
    const slot=$(mode==='presenter'?'presenter-current':'stage'),mounted=interactiveInstances.get(slot),origin=current;
    if(active&&!blackout&&mounted&&['next','previous'].includes(action)){
      navigationQueue=navigationQueue.then(async()=>{
        if(!active||current!==origin||interactiveInstances.get(slot)!==mounted)return;
        try{
          await mounted.ready;
          if(!active||current!==origin||interactiveInstances.get(slot)!==mounted)return;
          const result=await mounted.advance(action==='next'?1:-1);
          if(!result.consumed&&active&&current===origin&&interactiveInstances.get(slot)===mounted)navigateSlide(action,index);
        }catch{
          if(active&&current===origin&&interactiveInstances.get(slot)===mounted)navigateSlide(action,index);
        }
      });
      return;
    }
    navigateSlide(action,index);
  }
  function navigateSlide(action,index){
    const previousId=deck.slides[current].id;if(noteDrafts.has(previousId))void saveNotes(previousId);
    const from=current;
    if(action==='next'||action==='previous'){if(!emptyShow)({current,revealed}=nextBuildState(current,revealed,action==='next'?1:-1,deck.slides.map(buildsFor),active?deck.slides.map(slide=>slide.hidden):[]));}
    else{const route=active?shownIndices(deck.slides):deck.slides.map((_,index)=>index);emptyShow=action!=='goto'&&!route.length;if(!emptyShow){current=action==='first'?route[0]:action==='last'?route.at(-1):Math.max(0,Math.min(deck.slides.length-1,Number(index)||0));revealed=0;}}
    enteringInteractiveFromNext=action==='previous'&&current<from;
    render();enteringInteractiveFromNext=false;broadcast();$('presenter-filmstrip').querySelector('[aria-current="true"]')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  window.addEventListener('hashchange',()=>{
    const requested=slideFromHash();
    if(requested<0)return;
    const target=active?startIndex(deck.slides,requested):requested;
    if(target>=0&&target!==current)navigate('goto',target);
    else if(target===current&&target!==requested)render();
  });
  function tick(){$('elapsed').textContent=duration(clock.elapsed());$('wall-clock').textContent=new Intl.DateTimeFormat([],{hour:'2-digit',minute:'2-digit'}).format(new Date());}
  /** A deliberate display change leaves native fullscreen without ending the slideshow. */
  const fullscreenElement=()=>document.fullscreenElement||document.webkitFullscreenElement;
  function displayChange(pending=true){if(embedded)window.frameElement?.dispatchEvent(new CustomEvent('artifact-studio:display-change',{detail:pending}));else if(!pending)leavingFullscreen=false;else if(fullscreenElement())leavingFullscreen=true;}
  async function leaveFullscreen(){if(embedded){displayChange();hostMessage('fullscreen',{mode:'leave'});return;}if(!fullscreenElement())return;leavingFullscreen=true;try{await (document.exitFullscreen||document.webkitExitFullscreen).call(document);}catch{leavingFullscreen=false;}}
  async function fullscreen(){if(embedded){hostMessage('fullscreen',{mode:'toggle'});return;}try{if(fullscreenElement())await leaveFullscreen();else await (document.documentElement.requestFullscreen||document.documentElement.webkitRequestFullscreen).call(document.documentElement);displayStatus();}catch{displayStatus('Fullscreen unavailable in this browser.');}}
  function startClock(){clock.start();iconButton($('pause-timer'),'pause','Pause timer',false);tick();}
  /** Use CSS presentation immediately; native fullscreen remains subject to browser activation. */
  async function startPresentation(){
    if(active){endPresentation();return;}
    const initial=startIndex(deck.slides,current);emptyShow=initial<0;if(!emptyShow)current=initial;revealed=0;
    active=true;mode='single';clock.pause();clock.reset();startClock();render();
    // The launch button is now hidden. Give advance keys to the visible slide.
    $('stage').tabIndex=-1;$('stage').focus({preventScroll:true});
    if(!embedded)void fullscreen();
    if(!('getScreenDetails' in window)||!navigator.permissions?.query)return;
    try{
      const permission=await navigator.permissions.query({name:'window-management'});
      if(permission.state!=='granted'||!active||ending||mode!=='single')return;
      const details=await window.getScreenDetails();
      if(!active||ending||mode!=='single')return;
      if(screenDetails!==details){screenDetails?.removeEventListener('screenschange',updateScreens);screenDetails=details;screenDetails.addEventListener('screenschange',updateScreens);}
      updateScreens();
      const other=details.screens.find(screen=>screen!==details.currentScreen);
      if(other&&channel)openAudience(other,true);
    }catch{}
  }
  async function endPresentation(){
    if(isAudience){channel?.postMessage({kind:'end'});return;}
    if(ending)return;
    await presenterVoice?.stop();
    if(ending)return;ending=true;
    active=false;clock.pause();audienceWindow?.close();audienceWindow=null;
    await Promise.all([...noteDrafts.keys()].map(id=>saveNotes(id)));
    if(embedded){hostMessage('end');return;}
    await leaveFullscreen();
    if(workspaceDeck){location.replace(`${workspacePrefix}/?deck=${encodeURIComponent(workspaceDeck)}#${encodeURIComponent(deck.slides[current].id)}`);return;}
    selectLayout('classic');mode='preview';blackout=false;emptyShow=false;setMotionOverride(query.get('motion')==='1');render();ending=false;
  }
  function screenKey(screen){return `${screen.left},${screen.top},${screen.width},${screen.height}`;}
  function updateScreens(){
    const screens=screenDetails?.screens||[];$('screen-choice').hidden=screens.length<2;$('swap-displays').hidden=screens.length<2;
    $('screen-choice').innerHTML=screens.map((screen,index)=>`<option value="${index}">${escape(screen.label||`Display ${index+1}`)}${screen===screenDetails.currentScreen?' · this screen':''}</option>`).join('');
    if(selectedScreen){const found=screens.findIndex(screen=>screenKey(screen)===screenKey(selectedScreen));if(found<0&&audienceWindow){audienceWindow.close();audienceWindow=null;mode='single';render();}else $('screen-choice').value=String(found);}
  }
  /** Open the audience window when allowed and expose an explicit retry when popups are blocked. */
  function openAudience(screen=selectedScreen,automatic=false){
    if(!channel){displayStatus('Audience windows unavailable. Continue on this screen.');return;}
    selectedScreen=screen;
    const url=new URL(location.href);url.searchParams.set('audience','1');url.searchParams.set('channel',channelName);url.searchParams.delete('presenter');
    if(motionOverride)url.searchParams.set('motion','1');else url.searchParams.delete('motion');
    const geometry=screen?`,left=${screen.availLeft},top=${screen.availTop},width=${screen.availWidth},height=${screen.availHeight}`:'';
    displayChange();
    audienceWindow=window.open(url.href,`slide-audience-${channelName}`,`popup${geometry}`);
    if(!audienceWindow&&automatic){displayChange(false);return;}
    mode='presenter';void leaveFullscreen();active=true;render();updateScreens();
    $('open-audience').hidden=!!audienceWindow;
    if(!audienceWindow)displayStatus('Pop-up blocked. Allow pop-ups, then retry.');
    else{displayStatus('Audience window open. Check its display.');try{audienceWindow.focus();}catch{}broadcast(true);}
  }
  function blackScreen(){if(isAudience){channel?.postMessage({kind:'blackout'});return;}blackout=!blackout;render();broadcast();}
  function showPresenter(){if(isAudience)return;if(!active){const initial=startIndex(deck.slides,current);emptyShow=initial<0;if(!emptyShow)current=initial;revealed=0;startClock();}active=true;mode='presenter';void leaveFullscreen();$('open-audience').hidden=!!audienceWindow;render();}
  /** Open from the click, then place the window when display access resolves. */
  function presentWithAudience(){
    if(isAudience)return;
    let discovery=null;
    try{if('getScreenDetails' in window)discovery=Promise.resolve(window.getScreenDetails()).then(details=>({details}),error=>({error}));}catch(error){discovery=Promise.resolve({error});}
    if(audienceWindow?.closed)audienceWindow=null;
    showPresenter();
    if(!audienceWindow)openAudience();
    const opened=audienceWindow;
    if(!opened)return;
    if(!discovery){displayStatus('Display selection unavailable in this browser. Move the audience window to another display.');return;}
    discovery.then(({details,error})=>{
      if(!active||ending||audienceWindow!==opened)return;
      if(error){displayStatus(error?.name==='NotAllowedError'?'Display access denied. Move the audience window manually.':'Display access unavailable. Move the audience window manually.');return;}
      if(screenDetails!==details){screenDetails?.removeEventListener('screenschange',updateScreens);screenDetails=details;screenDetails.addEventListener('screenschange',updateScreens);}
      selectedScreen=details.screens.find(screen=>screen!==details.currentScreen)||null;
      updateScreens();
      if(!selectedScreen){displayStatus('No other display detected. Move the audience window manually if needed.');return;}
      try{opened.moveTo(selectedScreen.availLeft,selectedScreen.availTop);opened.resizeTo(selectedScreen.availWidth,selectedScreen.availHeight);displayStatus('Audience window open. Check its display.');}
      catch{displayStatus('Could not place the audience window. Move it manually.');}
    });
  }
  function selectIndex(event){const button=event.target.closest('[data-index]');if(button)navigate('goto',Number(button.dataset.index));}
  let overviewReturnFocus=null;
  function showAllSlides(){if(isAudience){channel?.postMessage({kind:'overview'});return;}overviewReturnFocus=document.activeElement;renderThumbnails($('all-slides-grid'));overview.showModal();overview.querySelector(`[data-index="${current}"]`)?.focus();}
  overview.addEventListener('close',()=>{if(overviewReturnFocus?.isConnected&&overviewReturnFocus.getClientRects().length)overviewReturnFocus.focus();overviewReturnFocus=null;});
  $('all-slides-button').addEventListener('click',showAllSlides);$('close-all-slides').addEventListener('click',()=>overview.close());
  $('all-slides-grid').addEventListener('click',event=>{if(!event.target.closest('[data-index]'))return;selectIndex(event);overview.close();});
  function stageContextMenu(event){if(!active)return;event.preventDefault();showAllSlides();}
  for(const id of ['stage','presenter-current'])$(id).addEventListener('contextmenu',stageContextMenu);
  for(const id of ['previous','presenter-previous','single-previous'])$(id).addEventListener('click',()=>navigate('previous'));
  for(const id of ['next','presenter-next-button','single-next'])$(id).addEventListener('click',()=>navigate('next'));
  $('dots').addEventListener('click',selectIndex);$('presenter-filmstrip').addEventListener('click',selectIndex);
  $('present-button').addEventListener('click',()=>active?endPresentation():startPresentation());
  $('end-presentation').addEventListener('click',endPresentation);$('exit-slideshow').addEventListener('click',endPresentation);
  $('show-presenter').addEventListener('click',presentWithAudience);$('show-presenter').hidden=isAudience;
  $('audience-view-button').addEventListener('click',()=>{mode='single';render();});
  $('open-audience').addEventListener('click',presentWithAudience);
  $('screen-choice').addEventListener('change',event=>{const screen=screenDetails?.screens[Number(event.target.value)];if(screen){selectedScreen=screen;if(audienceWindow){try{audienceWindow.moveTo(screen.availLeft,screen.availTop);audienceWindow.resizeTo(screen.availWidth,screen.availHeight);displayStatus('Audience window open. Check its display.');}catch{displayStatus('Could not change displays. Move the audience window manually.');}}else openAudience(screen);}});
  $('swap-displays').addEventListener('click',()=>{if(!audienceWindow||!screenDetails||!selectedScreen)return;const original=screenDetails.currentScreen;try{window.moveTo(selectedScreen.availLeft,selectedScreen.availTop);window.resizeTo(selectedScreen.availWidth,selectedScreen.availHeight);audienceWindow.moveTo(original.availLeft,original.availTop);audienceWindow.resizeTo(original.availWidth,original.availHeight);selectedScreen=original;updateScreens();displayStatus('Displays changed. Check both windows.');}catch{displayStatus('Could not swap displays. Move the windows manually.');}});
  for(const id of ['single-fullscreen','presenter-fullscreen','audience-fullscreen'])$(id).addEventListener('click',fullscreen);
  for(const id of ['blackout-button','single-blackout'])$(id).addEventListener('click',blackScreen);
  $('pause-timer').addEventListener('click',()=>{if(clock.running)clock.pause();else clock.start();iconButton($('pause-timer'),clock.running?'pause':'play',clock.running?'Pause timer':'Resume timer',false);tick();});
  $('reset-timer').addEventListener('click',()=>{clock.reset();tick();});
  $('laser-button').addEventListener('click',()=>{laser=!laser;$('laser-button').setAttribute('aria-pressed',String(laser));if(!laser)channel?.postMessage({kind:'pointer',visible:false});});
  function pointAtSlide(event){if(!laser||performance.now()-lastPointer<30)return;lastPointer=performance.now();const rect=event.currentTarget.getBoundingClientRect();channel?.postMessage({kind:'pointer',visible:true,x:(event.clientX-rect.left)/rect.width,y:(event.clientY-rect.top)/rect.height});}
  function hidePointer(){channel?.postMessage({kind:'pointer',visible:false});}
  $('presenter-current').addEventListener('pointermove',pointAtSlide);
  $('presenter-current').addEventListener('pointerleave',hidePointer);
  $('presenter-notes').addEventListener('input',event=>editNotes(event.target.value));$('notes-text').addEventListener('input',event=>editNotes(event.target.value));
  $('presenter-notes').addEventListener('blur',()=>saveNotes());$('notes-text').addEventListener('blur',()=>saveNotes());$('save-presenter-notes').addEventListener('click',async()=>{await presenterVoice?.stop();await saveNotes();});
  for(const [id,delta] of [['notes-smaller',-2],['notes-larger',2]])$(id).addEventListener('click',()=>{noteFont=Math.max(14,Math.min(40,noteFont+delta));$('presenter-notes').style.fontSize=`${noteFont}px`;});
  $('notes-button').addEventListener('click',()=>{presenterVoice?.cancel();notesGeneration++;$('notes-text').value=noteValue();$('notes-hint').textContent='';$('notes-dialog').showModal();void loadPresenterVoice();});
  $('notes-dialog').addEventListener('close',()=>noteVoiceHandles.get('notes-text')?.cancel());
  $('sources-button').addEventListener('click',()=>{$('sources-list').innerHTML=(deck.slides[current].sources||[]).map(source=>`<div class="source">${source.url?`<a href="${escape(source.url)}" target="_blank" rel="noopener">${escape(source.label)}</a>`:escape(source.label)}</div>`).join('')||'No sources.';$('sources-dialog').showModal();});
  document.querySelectorAll('[data-close]').forEach(button=>button.addEventListener('click',()=>$(button.dataset.close).close()));
  function stageClick(event){
    if(!active||laser||event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||event.target.closest?.('a,button,input,textarea,select,video,audio,[contenteditable],[role="button"],[data-index]'))return;
    navigate('next');
  }
  for(const id of ['stage','presenter-current'])$(id).addEventListener('click',stageClick);
  function presentationKey(event){
    const editing=!!event.target.closest?.('textarea,input,select,[contenteditable]'),control=!!event.target.closest?.('button,a,[role="button"]'),dialog=!!document.querySelector('dialog[open]');
    const action=keyAction(event,{active,editing,control,dialog});
    if(action){
      event.preventDefault();
      if(action==='end'){void endPresentation();return;}
      const slot=$(mode==='presenter'?'presenter-current':'stage'),mounted=interactiveInstances.get(slot);
      if(active&&!blackout&&mounted){
        const {key,code,location,shiftKey}=event;
        const stillCurrent=()=>active&&!blackout&&interactiveInstances.get(slot)===mounted;
        void mounted.ready.then(()=>{
          if(stillCurrent())mounted.forwardKey({key,code,location,shiftKey});
        },()=>{if(stillCurrent())navigate(action);});
      }else navigate(action);
      return;
    }
    if(active||editing||control||dialog||event.ctrlKey||event.metaKey||event.altKey)return;
    if(!isAudience&&event.key.toLowerCase()==='n')$('notes-button').click();
    if(!isAudience&&event.key.toLowerCase()==='s')$('sources-button').click();
    if(event.key.toLowerCase()==='f')void fullscreen();
  }
  document.addEventListener('keydown',presentationKey);
  function fullscreenChanged(){if(embedded||fullscreenElement())return;if(leavingFullscreen){leavingFullscreen=false;return;}if(active&&!ending&&!isAudience)void endPresentation();}
  document.addEventListener('fullscreenchange',fullscreenChanged);document.addEventListener('webkitfullscreenchange',fullscreenChanged);
  if(embedded)window.addEventListener('message',event=>{if(event.source!==window.parent||event.origin!==location.origin||event.data?.type!=='artifact-studio:host')return;if(event.data.action==='end')void endPresentation();if(event.data.action==='fullscreen-state')for(const id of ['single-fullscreen','presenter-fullscreen']){$(id).disabled=!event.data.available;$(id).title=event.data.available?'Fullscreen':'Fullscreen unavailable in this browser';}});
  function stageWheel(event){if(Math.abs(event.deltaY)<18||performance.now()-lastWheel<650)return;event.preventDefault();lastWheel=performance.now();navigate(event.deltaY>0?'next':'previous');}
  $('normal-view').addEventListener('wheel',stageWheel,{passive:false});
  if(!workspaceDeck&&!isAudience){try{const saved=JSON.parse(localStorage.getItem(`slide-notes-${deck.id}`)||'{}');for(const slide of deck.slides)if(typeof saved[slide.id]==='string')slide.notes=saved[slide.id];}catch{}}
  if(channel)channel.onmessage=event=>{
    const data=event.data;if(!data||typeof data!=='object')return;
    if(data.kind==='interactive-state')interactiveState(data.slide_id,data.state,null,false);
    if(data.kind==='ready'&&!isAudience)broadcast(true);
    if(data.kind==='navigate'&&!isAudience)navigate(data.action,data.index);
    if(data.kind==='blackout'&&!isAudience)blackScreen();
    if(data.kind==='end'&&!isAudience)endPresentation();
    if(data.kind==='overview'&&!isAudience)showAllSlides();
    if(data.kind==='state'&&isAudience){if(typeof data.motionOverride==='boolean')setMotionOverride(data.motionOverride);if(data.interactive_states&&typeof data.interactive_states==='object')for(const [id,state] of Object.entries(data.interactive_states))interactiveState(id,state,null,false);if(Array.isArray(data.slides)&&data.slides.length)deck.slides=data.slides;if(Number.isInteger(data.current)&&data.current>=0&&data.current<deck.slides.length){current=data.current;revealed=Math.max(0,Math.min(buildsFor(deck.slides[current]),Number(data.revealed)||0));blackout=!!data.blackout;emptyShow=!!data.emptyShow;render();}}
    if(data.kind==='pointer'&&isAudience){let dot=$('stage').querySelector('.laser-pointer');if(!dot){dot=pointer;$('stage').append(dot);}dot.hidden=!data.visible;if(data.visible){dot.style.left=`${Math.max(0,Math.min(1,data.x))*100}%`;dot.style.top=`${Math.max(0,Math.min(1,data.y))*100}%`;}}
  };
  if(isAudience){channel?.postMessage({kind:'ready'});void fullscreen();}
  const timer=setInterval(()=>{tick();if(audienceWindow?.closed){audienceWindow=null;$('open-audience').hidden=false;if(active&&mode==='presenter'){mode='single';render();}}},500);
  motionPreference?.addEventListener('change',()=>{updateMotionButton();for(const animation of slideAnimations.values())animation.update(revealed,{build:animation.build});});
  window.addEventListener('beforeprint',()=>{for(const animation of slideAnimations.values())animation.beforePrint();});
  window.addEventListener('afterprint',()=>{for(const animation of slideAnimations.values())animation.afterPrint();});
  window.addEventListener('beforeunload',()=>{canvasObserver.disconnect();presenterVoice?.destroy();for(const mounted of interactiveInstances.values())mounted.dispose();for(const animation of slideAnimations.values())animation.dispose();persistNotes();if(!isAudience)audienceWindow?.close();channel?.close();clearInterval(timer);});
  render();tick();
  hostMessage('ready');
  if(query.get('presenter')==='1'&&!isAudience)showPresenter();
  else if(query.get('present')==='1'&&!isAudience){active=false;void startPresentation();}
})();
