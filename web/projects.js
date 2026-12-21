/* Local portable projects and audience exports. */
window.SlideProjects={
  init({toast,read,capture,restore,showIssue,labelFor}){
    const studioPath=path=>window.ArtifactSession?.path?.(path) ?? path;
    const $=id=>document.getElementById(id),dialog=$('project-dialog');
    const {button,svg}=window.SlideIcons;
    for(const [id,icon,label,show] of [
      ['project-button','external','Export presentation…',true],['close-project','close','Close',false]
    ])button($(id),icon,label,show);
    for(const [id,icon,label,detail,format] of [
      ['save-project','save','Download editable copy','.artifact-studio.zip · Slides, notes & feedback','project'],
      ['export-pptx','presentation','PowerPoint','Editable slides · .pptx','pptx'],
      ['export-html','code','HTML','Images & animations','html'],
      ['export-pdf','pdf','PDF','Print or save as PDF','pdf']
    ]){
      const control=$(id);control.className='file-choice';control.dataset.format=format;
      control.innerHTML=`<span class="file-choice-icon" aria-hidden="true">${svg(icon)}</span><span class="file-choice-copy"><strong>${label}</strong><span id="${id}-detail">${detail}</span></span>`;
      control.setAttribute('aria-label',id.startsWith('export-')?`Export ${label}`:label);control.setAttribute('aria-describedby',`${id}-detail`);
    }
    const hidden=$('project-include-hidden'),issues=$('powerpoint-issues');
    const scoped=document.documentElement.hasAttribute('data-shared-editor');
    const {slideCounts,slideSummary}=window.ArtifactSharing;
    let busy=false,problemCount=0;
    function update(){
      const deck=read(),context=$('project-context'),counts=slideCounts(deck?.slides||[]);
      const visible=counts.slideCount-counts.hiddenCount;
      context.textContent=deck?.title||'';context.title=context.textContent;context.hidden=!deck;
      hidden.parentElement.hidden=scoped||!counts.hiddenCount;
      hidden.disabled=busy;
      $('project-slide-count').textContent=slideSummary(counts,hidden.checked);
      $('export-pptx').disabled=busy||!visible;
      if(!$('export-pptx').hasAttribute('aria-busy')){
        const description=counts.hiddenCount
          ? `${visible} visible ${visible===1?'slide':'slides'} only` : 'Editable slides · .pptx';
        const warning=problemCount?`Review ${problemCount} compatibility ${problemCount===1?'issue':'issues'}`:'';
        $('export-pptx-detail').textContent=[warning,(!warning||counts.hiddenCount)&&description].filter(Boolean).join(' · ');
      }
      for(const id of ['export-html','export-pdf'])$(id).disabled=busy||!deck||(!visible&&!hidden.checked);
      for(const id of ['project-button','save-project'])$(id).disabled=busy||!deck;
      $('project-file').disabled=busy;
    }
    /** Inspect inert markup, keeping every reveal and the saved slide untouched. */
    function checkPowerPoint(deck){
      const problems=[],template=document.createElement('template');
      const motion=[
        ['[data-build],[data-auto-reveal]','Reveal'],
        ['[data-animate-grow="x"],[data-animate-grow="x-reverse"]','Growth animation'],
        ['[data-count-to]','Counter animation'],
        ['animate,animateMotion,animateTransform,set','SVG animation']
      ];
      const selector=motion.map(([query])=>query).join(',');
      for(const item of deck.slides){
        if(item.hidden)continue;
        if(item.interactive_html||item.interactive_html_bytes){
          problems.push({slide_id:item.id,kind:'Interactive content'});continue;
        }
        if(!/data-(?:build|auto-reveal|animate-grow|count-to)|<(?:animate|set)/i.test(item.html))continue;
        template.innerHTML=item.html;
        const slide=template.content.querySelector('.slide');
        if(!slide||(!slide.matches(selector)&&!slide.querySelector(selector)))continue;
        const elements=[slide,...slide.querySelectorAll('*')];
        elements.forEach((element,index)=>{
          const match=motion.find(([query])=>element.matches(query));
          if(match)problems.push({slide_id:item.id,element_index:index,kind:match[1],label:labelFor(element)});
        });
      }
      return problems;
    }
    function review(deck,problems,message){
      const list=issues.querySelector('div');
      list.replaceChildren();
      issues.hidden=!problems.length;
      if(issues.hidden)return;
      issues.querySelector('p').textContent=message;
      for(const problem of problems){
        const index=deck.slides.findIndex(item=>item.id===problem.slide_id);
        if(index<0)continue;
        const item=deck.slides[index],link=document.createElement('button');
        let label=problem.label;
        if(!label&&problem.element_index>0){
          const template=document.createElement('template');
          template.innerHTML=item.html;
          const element=template.content.querySelector('.slide')?.querySelectorAll('*')[problem.element_index-1];
          if(element)label=labelFor(element);
        }
        link.type='button';
        link.textContent=[`Slide ${index+1} · ${item.title}`,problem.kind,label].filter(Boolean).join(' · ');
        link.addEventListener('click',()=>{
          dialog.close();
          void showIssue(deck.id,item,problem.element_index);
        });
        list.append(link);
      }
      $('powerpoint-issues-title').focus();
    }
    function download(blob,name){const url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
    async function responseData(response){
      if(response.ok)return response;
      const error=await response.json().catch(()=>null);
      throw Object.assign(new Error(typeof error?.detail==='string'?error.detail:'Studio could not complete the request. Try again.'),{issue:error?.issue});
    }
    hidden.addEventListener('change',update);
    $('project-button').addEventListener('click',()=>{
      const deck=read();if(!deck)return;
      hidden.checked=false;issues.hidden=true;
      problemCount=checkPowerPoint(deck).length;
      update();$('project-error').textContent='';dialog.showModal();
    });
    $('close-project').addEventListener('click',()=>dialog.close());
    $('save-project').addEventListener('click',async()=>{
      const deck=read();if(!deck||busy)return;busy=true;update();$('project-error').textContent='';
      try{const state=await capture();if(read()?.id!==deck.id)throw new Error('The presentation changed. Download a copy of the current presentation again.');const response=await responseData(await fetch(studioPath(`/api/decks/${encodeURIComponent(deck.id)}/project`),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(state)}));download(await response.blob(),`${deck.id}.artifact-studio.zip`);toast('Editable presentation copy downloaded.');dialog.close();}
      catch(error){$('project-error').textContent=error.message;}
      finally{busy=false;update();}
    });
    $('project-file').addEventListener('change',async event=>{
      const file=event.target.files[0];if(!file||busy)return;
      if(file.size>100*1024*1024){toast('Choose an editable copy below 100 MB.',true);event.target.value='';return;}
      busy=true;update();
      try{await capture();const response=await responseData(await fetch(studioPath('/api/projects/open'),{method:'POST',headers:{'Content-Type':'application/zip'},body:file}));const opened=await response.json();await restore(opened);toast('Presentation imported.');}
      catch(error){toast(error.message,true);}
      finally{busy=false;update();event.target.value='';}
    });
    for(const format of ['html','pptx']){
      const control=$('export-'+format),detail=$(control.id+'-detail'),description=detail.textContent;
      control.addEventListener('click',async()=>{
        const deck=read();
        if(!deck||busy)return;
        $('project-error').textContent='';
        if(format==='pptx'){
          const problems=checkPowerPoint(deck);
          problemCount=problems.length;
          update();
          const changes=[];
          if(problems.some(problem=>problem.kind!=='Interactive content'))changes.push('remove the listed animations');
          if(problems.some(problem=>problem.kind==='Interactive content'))changes.push('replace interactive content with static text and shapes');
          review(deck,problems,`For editable PowerPoint slides, ${changes.join(' and ')} in a copy. Export HTML to keep the original effects.`);
          if(problems.length)return;
        }
        busy=true;update();
        detail.textContent='Preparing download…';control.setAttribute('aria-busy','true');
        try{
          const query=format==='html'&&hidden.checked?'?include_hidden=true':'';
          const path=studioPath(`/api/decks/${encodeURIComponent(deck.id)}/exports/${format}${query}`);
          const response=await responseData(await fetch(path));
          download(await response.blob(),`${deck.id}.${format}`);
          dialog.close();
        }catch(error){
          if(error.issue)review(deck,[error.issue],error.message);
          else $('project-error').textContent=error.message;
        }
        finally{detail.textContent=description;control.removeAttribute('aria-busy');busy=false;update();}
      });
    }
    $('export-pdf').addEventListener('click',()=>{
      const deck=read();if(!deck)return;
      const query=hidden.checked?'&include_hidden=true':'';
      window.open(studioPath(`/api/decks/${encodeURIComponent(deck.id)}/exports/pdf?preview=1${query}`),'_blank','noopener');
      dialog.close();
    });
    function save(){update();if($('save-project').disabled)return;$('project-error').textContent='';dialog.showModal();$('save-project').click();}
    function open(){if(!busy)$('project-file').click();}
    return {update,save,open};
  }
};
