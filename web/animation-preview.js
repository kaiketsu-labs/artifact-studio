/* Local playback over a disposable copy; the editable preview remains untouched. */
((root)=>{
  'use strict';
  /** Replay numbered builds in order, respecting their actual delays and durations. */
  class Playback {
    constructor(motion,steps,{now=()=>performance.now(),requestFrame=callback=>requestAnimationFrame(callback),cancelFrame=id=>cancelAnimationFrame(id),cssDeadline=()=>0,onFinish=()=>{}}={}){
      this.motion=motion;this.steps=steps;this.now=now;this.requestFrame=requestFrame;this.cancelFrame=cancelFrame;this.cssDeadline=cssDeadline;this.onFinish=onFinish;this.frame=null;this.stopped=false;this.step=0;
    }
    start(){this.advance();}
    advance(){
      this.motion.update(this.step);
      const now=this.now(),parts=this.motion.parts.filter(part=>part.active&&!part.done);
      this.until=Math.max(now+900,...parts.map(part=>this.motion.deadline(part)+part.duration+350),this.cssDeadline(now));
      this.frame=this.requestFrame(()=>this.tick());
    }
    tick(){
      if(this.stopped)return;
      this.frame=null;
      this.until=Math.max(this.until,this.cssDeadline(this.now()));
      if(this.now()>=this.until){
        if(this.step===this.steps){this.stop();this.onFinish();return;}
        this.step++;this.advance();return;
      }
      this.frame=this.requestFrame(()=>this.tick());
    }
    stop(){if(this.stopped)return;this.stopped=true;if(this.frame!==null)this.cancelFrame(this.frame);this.frame=null;this.motion.dispose();}
  }
  /** Start CSS entrances when their reveal becomes visible, including delayed groups. */
  class CSSPlayback {
    constructor(doc){this.doc=doc;this.states=new Map();}
    sync(now){
      for(const animation of this.doc.getAnimations()){
        const hidden=!!animation.effect?.target?.closest?.('[data-build].unrevealed,[data-auto-reveal].unrevealed');
        let state=this.states.get(animation);
        if(!state){
          state={started:false,end:0};this.states.set(animation,state);
          if('transitionProperty' in animation){
            if(hidden)animation.finish();
            else{const end=animation.effect?.getComputedTiming().endTime;state.end=now+(Number.isFinite(end)?Math.max(0,end-(Number(animation.currentTime)||0)):6000)+350;}
            state.started=true;
          }
          else{animation.pause();animation.currentTime=0;}
        }
        if(hidden||state.started)continue;
        animation.currentTime=0;animation.play();state.started=true;
        const end=animation.effect?.getComputedTiming().endTime;
        state.end=now+(Number.isFinite(end)?end:6000)+350;
      }
      return Math.max(0,...[...this.states.values()].map(state=>state.end));
    }
  }
  /** Detect authored motion after styles load, including CSS keyframes without builds. */
  function hasAnimations(doc){
    const slide=doc?.querySelector('.slide');if(!slide)return false;
    if(doc.getAnimations().length)return true;
    if(slide.querySelector('[data-build],[data-auto-reveal],[data-animate-grow="x"],[data-animate-grow="x-reverse"]'))return true;
    if([...slide.querySelectorAll('[data-count-to]')].some(element=>!element.childElementCount&&element.getAttribute('data-count-to').trim()!==''&&Number.isFinite(Number(element.getAttribute('data-count-to')))))return true;
    return [slide,...slide.querySelectorAll('*')].some(element=>doc.defaultView.getComputedStyle(element).animationName.split(',').some(name=>name.trim()!=='none'));
  }
  /** Keep ordinary previews complete and still; authored CSS remains unchanged. */
  function freeze(doc){for(const animation of doc.getAnimations()){animation.pause();const end=animation.effect?.getComputedTiming().endTime;animation.currentTime=Number.isFinite(end)?end:0;}}
  /** Keep playback, selection and unsent edits isolated from each other. */
  function create({button,frame,wrap,documentFor,interactiveContent=()=>'',onState=()=>{},onError=()=>{},onStep=()=>{},canSeek=()=>true,draftTarget=()=>null}){
    let layer=null,playback=null,epoch=0,timeout=null,available=false;
    const get=id=>button.ownerDocument.getElementById(id);
    const controls=get('build-review'),slider=get('step-review-range');
    const back=get('build-back'),forward=get('build-forward'),replay=get('build-replay'),exit=get('build-exit');
    root.SlideIcons.button(back,'left','Previous animation step');
    root.SlideIcons.button(forward,'right','Next animation step');
    root.SlideIcons.button(replay,'play','Replay step');
    root.SlideIcons.button(exit,'close','Return to full slide');
    let step=null,steps=0,motion=null,reviewFrame=null,reviewLayer=null;
    function updateControls(){
      controls.hidden=!steps;
      if(!steps)return;
      const position=step??steps;
      const label=step===null?'Full slide':step===0?'Start':`Click ${step}`;
      get('step-review-label').textContent=label;
      slider.max=String(steps);slider.value=String(position);
      slider.setAttribute('aria-valuetext',label);
      back.disabled=position===0;forward.disabled=position===steps;
      replay.disabled=step===0;exit.hidden=step===null;
    }
    function clearReview(){
      motion?.dispose();motion=null;
      reviewFrame?.dispose();reviewFrame=null;
      reviewLayer?.remove();reviewLayer=null;
      wrap.classList.remove('reviewing-interactive');
      frame.inert=false;frame.removeAttribute('aria-hidden');
      step=null;
    }
    function seek(position,{animate=false,notify=true,anchor=null}={}){
      if(!steps||position!==null&&(!Number.isInteger(position)||position<0||position>steps))return false;
      if(notify&&!canSeek()){updateControls();return false;}
      if(layer)stop();
      clearReview();
      step=position;
      const content=interactiveContent();
      if(step!==null&&content){
        const overlay=button.ownerDocument.createElement('div');
        overlay.className='animation-preview';
        const pin=button.ownerDocument.createElement('button');
        pin.type='button';pin.className='step-review-annotation';
        pin.setAttribute('aria-label','Select a point for feedback');
        pin.title='Click a point to include it with your feedback';
        const marker=button.ownerDocument.createElement('span');
        marker.className='step-review-point';marker.hidden=true;
        pin.append(marker);
        function showPoint({x,y}){
          marker.style.left=x*100+'%';marker.style.top=y*100+'%';marker.hidden=false;
        }
        pin.addEventListener('click',event=>{
          if(!canSeek())return;
          const rect=pin.getBoundingClientRect();
          const fraction=(pixel,length)=>Math.min(1,Math.max(0,pixel/length));
          const point=event.detail===0?{x:.5,y:.5}:{
            x:fraction(event.clientX-rect.left,rect.width),
            y:fraction(event.clientY-rect.top,rect.height)
          };
          showPoint(point);
          onStep(step,point);
        });
        if(anchor?.kind==='slide'&&anchor.x!=null&&anchor.y!=null)showPoint(anchor);
        reviewLayer=overlay;wrap.append(overlay);wrap.classList.add('reviewing-interactive');
        frame.inert=true;frame.setAttribute('aria-hidden','true');
        const mounted=root.ArtifactStudioInteractive.mount(overlay,content,{
          mode:'preview',stage:animate?Math.max(0,step-1):step,reduced_motion:!animate,
          onKey:event=>{
            if(event.key==='ArrowRight'&&mounted===reviewFrame){
              mounted.advance(1).catch(error=>{if(mounted===reviewFrame)onError(error.message);});
            }
          }
        });
        overlay.append(pin);reviewFrame=mounted;
        mounted.ready.then(info=>{
          if(mounted!==reviewFrame)return;
          if(!info.seekable||!info.steps)throw new Error('This slide does not provide a step review hook.');
          if(animate)mounted.forwardKey({key:'ArrowRight',code:'ArrowRight'});
        }).catch(error=>{
          if(mounted!==reviewFrame)return;
          clearReview();updateControls();onStep(null);onError(error.message);
        });
      }else if(step!==null){
        const slide=frame.contentDocument.querySelector('.slide');
        let settled=true;
        motion=new root.ArtifactStudioBuilds.BuildAnimations(slide,{reducedMotion:()=>settled||root.matchMedia('(prefers-reduced-motion: reduce)').matches});
        if(animate){motion.update(Math.max(0,step-1));settled=false;}
        motion.update(step);
        if(!animate)freeze(frame.contentDocument);
      }
      updateControls();
      if(notify)onStep(step);
      return true;
    }
    slider.addEventListener('input',()=>seek(Number(slider.value)));
    back.addEventListener('click',()=>seek((step??steps)-1));
    forward.addEventListener('click',()=>seek((step??steps)+1));
    replay.addEventListener('click',()=>seek(step??steps,{animate:true}));
    exit.addEventListener('click',()=>{if(seek(null))slider.focus();});
    function render(){root.SlideIcons.button(button,layer?'stop':'play',layer?'Stop preview':interactiveContent()?'Play interactive slide':available?'Play animations':'No animations on this slide');button.disabled=!available;button.dataset.playing=String(!!layer);onState(!!layer);}
    function stop(){frame.inert=false;frame.removeAttribute('aria-hidden');epoch++;clearTimeout(timeout);playback?.stop();playback=null;layer?.remove();layer=null;wrap.classList.remove('is-playing');render();}
    function reset(){stop();clearReview();steps=0;updateControls();available=false;render();}
    function bind(){
      const content=interactiveContent(),slide=frame.contentDocument?.querySelector('.slide');
      available=!!content||hasAnimations(frame.contentDocument);
      const {buildCount}=root.ArtifactStudioBuilds;
      function interactiveSteps(html){
        const template=button.ownerDocument.createElement('template');
        template.innerHTML=html;
        const count=Number(template.content.querySelector('[data-steps]')?.dataset.steps);
        return Number.isInteger(count)?Math.max(0,Math.min(50,count)):0;
      }
      steps=content?interactiveSteps(content):buildCount(slide?.outerHTML||'');
      clearReview();updateControls();render();
      const saved=draftTarget();
      if(saved?.step!=null)seek(saved.step,{notify:false,anchor:saved});
    }
    function play(){
      if(layer){stop();return;}
      if(!available)return;
      if(step!==null&&!seek(null))return;
      const content=interactiveContent();
      if(content){frame.inert=true;frame.setAttribute('aria-hidden','true');const overlay=document.createElement('div');overlay.className='animation-preview is-interactive';layer=overlay;wrap.append(overlay);wrap.classList.add('is-playing');const mounted=root.ArtifactStudioInteractive.mount(overlay,content,{mode:'preview',onKey:event=>{if(event.key==='Escape')stop();}});playback={stop:mounted.dispose};mounted.ready.catch(error=>{if(layer===overlay){stop();onError(error.message);}});render();return;}
      const slide=frame.contentDocument?.querySelector('.slide');if(!slide)return;
      const token=++epoch,overlay=document.createElement('div'),copy=document.createElement('iframe');
      overlay.className='animation-preview';overlay.inert=true;overlay.setAttribute('aria-hidden','true');overlay.hidden=true;
      copy.setAttribute('sandbox','allow-same-origin');copy.tabIndex=-1;copy.title='Animation preview';overlay.append(copy);layer=overlay;wrap.append(layer);render();
      const fail=()=>{if(epoch!==token)return;stop();onError('Animation preview couldn’t load. Try again.');};
      timeout=setTimeout(fail,10000);copy.onerror=fail;
      copy.onload=async()=>{
        try{
          const doc=copy.contentDocument;await doc.fonts.ready;if(epoch!==token)return;
          if(!doc.querySelector('link[rel=stylesheet]')?.sheet?.cssRules.length){fail();return;}
          clearTimeout(timeout);
          const target=doc.querySelector('.slide'),{BuildAnimations,buildCount}=root.ArtifactStudioBuilds;
          const motion=new BuildAnimations(target,{reducedMotion:()=>root.matchMedia('(prefers-reduced-motion: reduce)').matches});
          const css=new CSSPlayback(doc);
          overlay.hidden=false;wrap.classList.add('is-playing');
          playback=new Playback(motion,buildCount(target.outerHTML),{cssDeadline:now=>css.sync(now),onFinish:stop});
          playback.start();
        }catch{fail();}
      };
      copy.srcdoc=documentFor(slide.outerHTML);
    }
    button.addEventListener('click',play);
    button.ownerDocument.addEventListener('keydown',event=>{if(layer&&event.key==='Escape'){event.preventDefault();event.stopPropagation();stop();}},true);
    root.addEventListener('pagehide',stop);
    render();return {bind,reset,stop,seek,currentStep:()=>step,setFrame(next){reset();frame=next;},isPlaying:()=>!!layer};
  }
  const api={Playback,CSSPlayback,hasAnimations,freeze,create};
  if(typeof module!=='undefined')module.exports=api;else root.SlideAnimationPreview=api;
})(typeof window==='undefined'?{}:window);
