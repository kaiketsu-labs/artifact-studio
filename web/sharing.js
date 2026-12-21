/* Share audience files through familiar destinations, never send a message. */
((root) => {
  'use strict';
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  /** Require an explicit audience format whenever a presentation is included. */
  function needsFormat(target) { return !!target.presentation; }
  /** Keep exports tied to the saved artifact version shown when Share was opened. */
  function requestFor(target, format, includeHidden = false) {
    if (needsFormat(target) && !['html','pdf'].includes(format)) throw new Error('Choose HTML or PDF.');
    return {scope:target.scope,id:target.id,format:needsFormat(target)?format:null,
      ...(needsFormat(target)?{include_hidden:includeHidden}:{}),
      ...(target.slide_ids?{slide_ids:target.slide_ids}:{}),
      ...(target.expected_hash?{expected_hash:target.expected_hash}:{})};
  }
  function slideCounts(slides) {
    return {slideCount:slides.length,hiddenCount:slides.filter(slide=>slide.hidden).length};
  }
  function slideSummary({slideCount,hiddenCount},includeHidden) {
    const count=slideCount-(includeHidden?0:hiddenCount);
    return `${count} ${count===1?'slide':'slides'}`+(hiddenCount?` · ${hiddenCount} hidden ${includeHidden?'included':'excluded'}`:'');
  }
  /** Detect the exact payload the device can accept; never replace files with a local URL. */
  function canShare(data, navigator = root.navigator) {
    if (typeof navigator?.share !== 'function') return false;
    try { return typeof navigator.canShare === 'function' ? !!navigator.canShare(data) : !data.files; }
    catch { return false; }
  }
  /** Mount one reusable macOS-inspired share panel for library and slide workspaces. */
  function create({doc = root.document, view = root, onError = () => {}} = {}) {
    const svg = name => view.SlideIcons.svg(name);
    const scoped=doc.documentElement.matches('[data-shared-editor],[data-native-conversation]');
    const dialog = doc.createElement('dialog');
    dialog.className = 'studio-share'; dialog.setAttribute('aria-labelledby','studio-share-title');
    doc.body.append(dialog);
    let target = null, format = null, includeHidden = false, prepared = null, busy = false, epoch = 0, trigger = null;
    let capabilities = null, preparing = null, nativeFile = null, generation = 0, nativeState = 'waiting', preparationController = null;
    async function exchange(path, body, signal) {
      const options=body === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
      const response = await view.fetch(view.ArtifactSession?.path?.(path) ?? path, {...options,signal});
      view.ArtifactSession?.observe?.(response);view.ArtifactSession?.assertActive?.();
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'Could not prepare the shared file.');
      return result;
    }
    async function attachmentBlob(file) {
      const response=await view.fetch(file.download_url);
      view.ArtifactSession?.observe?.(response);view.ArtifactSession?.assertActive?.();
      if(!response.ok){if(prepared===file)prepared=null;throw new Error('The attachment is unavailable. Your access may have changed.');}
      return response.blob();
    }
    const incomplete=()=>needsFormat(target)&&(!format||(!includeHidden&&target.slideCount===target.hiddenCount));
    function controls() {
      for (const button of dialog.querySelectorAll('[data-destination]')) {
        const destination=button.dataset.destination;
        button.disabled=busy || incomplete() || (destination==='system' && !['ready','failed'].includes(nativeState));
        if(destination==='outlook'){button.hidden=!capabilities?.outlook;button.title='New Outlook message with attachment';}
        if(destination==='system'){
          button.hidden=nativeState==='unsupported';
          button.innerHTML=svg(nativeState==='failed'?'refresh':'share')+`<span>${nativeState==='failed'?'Try again':'Share…'}</span>`;
        }
      }
      dialog.querySelector('.studio-share-native-hint').textContent=nativeState==='unsupported'
        ? 'File sharing isn’t available here. Save the file to attach it in Teams or another app.'
        : 'Choose Teams, Mail or another app available on your device.';
      for (const input of dialog.querySelectorAll('[name=share-format],[name=share-include-hidden]')) input.disabled = busy;
      if(needsFormat(target)){
        dialog.querySelector('.studio-share-hidden').hidden=!target.hiddenCount;
        dialog.querySelector('.studio-share-count').textContent=(target.slide_ids?'Selection · ':'')+slideSummary(target,includeHidden);
      }
      dialog.setAttribute('aria-busy', String(busy));
    }
    function render() {
      const project = target.scope === 'project', presentation = needsFormat(target);
      const invite = view.StudioInvitation?.available && !target.slide_ids && (project || target.scope === 'artifact');
      dialog.innerHTML = `<header class="studio-share-header"><h2 id="studio-share-title">Share ${project?'project':''}</h2><button type="button" data-share-close aria-label="Close share panel">${svg('close')}</button></header>
        <div class="studio-share-item"><span class="studio-share-file" data-file-kind="${project?'zip':presentation?'slides':escape(target.kind || 'file')}">${svg(project?'folder':presentation?'presentation':target.kind==='image'?'image':target.kind==='html'?'code':'file')}</span><div><strong>${escape(target.title)}</strong><span>${project?`${target.count ?? ''} artifacts · ZIP`:presentation?'Presentation':target.bundle?'File bundle':'Saved artifact'}</span></div></div>
        ${invite?`<button type="button" class="studio-share-system" data-share-invite>${svg('share')} Invite people or manage access</button><h3 class="studio-send-copy">Send a copy${project?' · ZIP':''}</h3>`:''}
        ${presentation?`<fieldset class="studio-share-formats"><legend>${project?'Choose presentation format':'Choose format'}</legend>${[['html','code','HTML','Interactive · images & animations'],['pdf','pdf','PDF','Still pages']].map(([value,icon,label,hint])=>`<label><input type="radio" name="share-format" value="${value}"><span class="studio-share-format-icon ${value}">${svg(icon)}</span><span><strong>${label}</strong><small>${hint}</small></span><span class="studio-share-radio" aria-hidden="true"></span></label>`).join('')}</fieldset><label class="studio-share-hidden" hidden><input type="checkbox" name="share-include-hidden"> Include hidden slides</label><p class="studio-share-count" aria-live="polite"></p><p class="studio-share-private">${svg('eyeOff')}No speaker notes or review chat</p>`:''}
        <div class="studio-share-native"><button type="button" class="studio-share-system" data-destination="system" aria-describedby="studio-share-native-hint" disabled></button><p id="studio-share-native-hint" class="studio-share-native-hint"></p></div>
        <div class="studio-share-destinations"><button type="button" data-destination="save"><span class="studio-share-app save">${svg('download')}</span><span>Save file</span></button><button type="button" data-destination="outlook" hidden><span class="studio-share-app outlook" aria-hidden="true"><b>O</b>${svg('mail')}</span><span>Outlook</span></button></div>
        <p class="studio-share-status" role="status" aria-live="polite"></p><p class="studio-share-error" role="alert" hidden></p><details class="studio-share-excluded" hidden><summary>Excluded files</summary><ul></ul></details>`;
      if(format)dialog.querySelector(`[name=share-format][value="${format}"]`).checked=true;
      controls();
    }
    function status(text) { dialog.querySelector('.studio-share-status').textContent = text; }
    function showError(error) { const node=dialog.querySelector('.studio-share-error');node.textContent=error.message;node.hidden=false;onError(error); }
    async function prepare() {
      if (!prepared && !preparing) {
        status('Preparing attachment…');
        const version=generation, controller=new view.AbortController();
        preparationController=controller;
        const timeout=view.setTimeout(()=>controller.abort(), 90000);
        preparing=exchange('/api/shares',requestFor(target, format, includeHidden),controller.signal).catch(error=>{if(controller.signal.aborted && version===generation)throw new Error('Preparing the attachment timed out. Try again or choose HTML.');throw error;}).then(receipt=>{if(version===generation)prepared=receipt;return receipt;}).finally(()=>{view.clearTimeout(timeout);if(version===generation){preparing=null;preparationController=null;}});
      }
      const receipt=prepared || await preparing;
      if(receipt===prepared){
        const excluded = dialog.querySelector('.studio-share-excluded');
        excluded.hidden = !receipt.excluded.length;
        excluded.querySelector('ul').innerHTML = receipt.excluded.map(path=>`<li>${escape(path)}</li>`).join('');
      }
      return receipt;
    }
    /** Prepare native sharing before the destination click retains browser activation. */
    async function warmSystem() {
      if(nativeState==='unsupported' || incomplete())return;
      const version=generation;
      nativeState='preparing';controls();dialog.querySelector('.studio-share-error').hidden=true;
      try {
        const file=await prepare();if(version!==generation)return;
        const attachment=new view.File([await attachmentBlob(file)],file.filename,{type:file.media_type});
        if(version!==generation)return;
        const supported=canShare({files:[attachment],title:target.title},view.navigator);
        nativeFile=supported?attachment:null;
        nativeState=supported?'ready':'unsupported';
        if(!busy)status('');controls();
      }catch(error) {if(version===generation){nativeFile=null;prepared=null;nativeState='failed';if(!busy){status('');showError(error);}controls();}}
    }
    async function deliver(destination) {
      if (busy || incomplete()) return;
      if(destination==='system' && nativeState==='failed'){void warmSystem();return;}
      const version=generation;busy=true; controls();dialog.querySelector('.studio-share-error').hidden=true;
      try {
        // No asynchronous work before this call: Safari needs the destination click's activation.
        if(destination==='system') {if(!nativeFile)return;await view.navigator.share({files:[nativeFile],title:target.title});if(version===generation)status('Shared with selected app.');return;}
        const file=await prepare();
        if(version!==generation)return;
        if (destination==='outlook') {
          status('Opening Outlook…');
          await exchange(`/api/shares/${encodeURIComponent(file.token)}/outlook`,{});
          if(version===generation)status('Draft opened in Outlook.');
        } else if (destination==='save') {
          const blob=scoped||target.slide_ids?await attachmentBlob(file):null;
          if(version!==generation)return;
          const url=blob?view.URL.createObjectURL(blob):file.download_url;
          const link=doc.createElement('a');link.href=url;link.download=file.filename;doc.body.append(link);link.click();link.remove();
          if(blob)view.setTimeout(()=>view.URL.revokeObjectURL(url),30_000);
          status(file.filename);
        }
      } catch(error) { if(version===generation){status('');if(error.name!=='AbortError')showError(destination==='system'?new Error('Could not open sharing. Try again or save the file.'):error);} }
      finally { if(version===generation){busy=false;controls();} }
    }
    dialog.addEventListener('change',event=>{if(['share-format','share-include-hidden'].includes(event.target.name)){generation++;preparationController?.abort();preparationController=null;if(event.target.name==='share-format')format=event.target.value;else includeHidden=event.target.checked;prepared=null;preparing=null;nativeFile=null;nativeState=typeof view.navigator.share==='function'?'waiting':'unsupported';status('');dialog.querySelector('.studio-share-error').hidden=true;controls();void warmSystem();}});
    dialog.addEventListener('click',event=>{
      if(event.target.closest('[data-share-close]')){dialog.close();return;}
      if(event.target.closest('[data-share-invite]')){
        if(busy || !view.StudioInvitation?.available)return;
        dialog.close();
        void view.StudioInvitation.open({kind:target.scope,id:target.id,title:target.title,anchor:trigger});
        return;
      }
      const button=event.target.closest('[data-destination]');
      if(button && !button.onclick)void deliver(button.dataset.destination);
    });
    dialog.addEventListener('close',()=>{epoch++;generation++;preparationController?.abort();preparationController=null;busy=false;nativeFile=null;if(trigger?.isConnected)trigger.focus({preventScroll:true});});
    return {async open(value,opener=doc.activeElement) {
      if(dialog.open || busy)return;
      trigger=opener;generation++;target={...value};format=value.format||null;includeHidden=false;prepared=null;preparing=null;nativeFile=null;capabilities=null;nativeState=typeof view.navigator.share==='function'?'waiting':'unsupported';busy=false;const version=++epoch;render();dialog.showModal();void warmSystem();
      try {capabilities=await exchange('/api/shares/capabilities');if(version===epoch)controls();}
      catch {if(version===epoch){capabilities={outlook:false};controls();}}
    }};
  }
  if(typeof module!=='undefined' && module.exports)module.exports={needsFormat,requestFor,canShare,slideCounts,slideSummary};
  else root.ArtifactSharing={create,canShare,slideCounts,slideSummary};
})(typeof window==='undefined'?globalThis:window);
