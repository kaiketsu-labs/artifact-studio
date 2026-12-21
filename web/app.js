(() => {
  'use strict';
  const $=id=>document.getElementById(id);
  const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  const sharedEditor=document.documentElement.hasAttribute('data-shared-editor');
  const studioHome=window.ArtifactSession.home();
  const studioPath=window.ArtifactSession.path;
  const launchParams=new URLSearchParams(location.search);
  const createOnOpen=launchParams.get('new')==='1';
  let openingFromLibrary=createOnOpen&&!launchParams.has('deck');
  const creationProject=openingFromLibrary?launchParams.get('project'):null;
  const nativeChat=sharedEditor||document.documentElement.hasAttribute('data-native-conversation');
  document.documentElement.toggleAttribute('data-native-conversation',nativeChat);
  const nativeConversation=window.StudioNativeConversation;
  const scopedChat=nativeConversation.create({api});
  const chatThreads=window.StudioChatTimeline.create();
  const collaborationChat=nativeChat?scopedChat:null;
  let conversation=null,conversationDeck='',conversationRead=0,conversationChannel='shared',unreadMentions=[];
  let legacyWorkflow=null;
  const listener=window.StudioChatTimeline.listenerStatus();
  let listenerUnverified=false;
  function showListener(){
    if(!deck)return;
    const state=collaborationChat?conversationWorkflow():deck.workflow;
    const valid=!collaborationChat || (conversation && conversationDeck===deck.id);
    const name=({codex:'Codex','claude-code':'Claude Code'})[state?.review_harness]||'Agent';
    const status=$('chat-agent-status');
    const connected=state?.agent_waiting===true;
    const title=connected?name+' connected'+(state.review_session?' · session '+state.review_session.slice(0,8):''):'Agent unavailable';
    if(status.dataset.harness!==(state?.review_harness||'')||!status.querySelector('.listener-label')){
      status.dataset.harness=state?.review_harness||'';
      status.innerHTML='<span class="listener-label" aria-hidden="true"></span>'+(brand(state?.review_harness)||svg('robot'))+'<span class="chat-agent-dot" aria-hidden="true"></span><span id="chat-agent-status-detail" class="sr-only"></span>';
    }
    status.title=title;
    status.setAttribute('aria-label','Agent connection status: '+title);
    const detail=$('chat-agent-status-detail');
    if(detail.textContent!==title)detail.textContent=title;
    listener.draw({status,list:$('feedback-list'),name,
      context:[studioHome,collaborationChat?conversation?.person:'local','deck',deck.id],
      privateChat:valid&&(!collaborationChat||conversationChannel==='private'),
      listening:valid&&!listenerUnverified?state?.agent_waiting:null});
  }
  function uncertainListener(id){
    if(deck?.id!==id)return;
    listenerUnverified=true;
    showListener();
  }
  const seenChat=new Map();
  const waitingForAgent=new Set();
  const commentAllowed=()=>!nativeChat||conversation?.access?.role==='comment'||conversation?.access?.role==='edit';
  const ownChatAgent=()=>{
    if(conversation?.access?.role!=='edit')return null;
    const own=conversation.agents.filter(agent=>agent.mine);
    return own.length===1?own[0]:own.find(agent=>agent.status==='listening')||null;
  };
  const sharedAgents=()=>conversation?.access?.role==='edit'?(conversation.agents||[]).filter(agent=>agent.mine||['direct','suggest'].includes(agent.collaborator_request_mode)):[];
  function renderRecipient(value=$('chat-recipient').value){
    const picker=$('chat-recipient'),agents=sharedAgents(),agent=agents.find(item=>item.id===value);
    const options=[new Option('Everyone',''),...agents.map(item=>new Option(`${item.name} · ${item.mine?'yours':item.email}`,item.id))];
    if(value&&!agent)options.push(new Option('Selected agent unavailable',value));
    if(JSON.stringify([...picker.options].map(item=>[item.value,item.text]))!==JSON.stringify(options.map(item=>[item.value,item.text])))picker.replaceChildren(...options);
    picker.value=value;
    const status=$('chat-recipient-status'),label=value?(agent?`${agent.status==='listening'?'Listening':'Queued until connected'} · ${agent.collaborator_request_mode==='suggest'?'Suggestions · ':''}Shared`:'Choose Everyone or another agent to send this draft.'):'';
    if(status.textContent!==label)status.textContent=label;
  }
  window.addEventListener('studio:before-conversation-change',event=>{
    if(!deck)return;
    if($('feedback-text').value.trim()||hasDeckFileDrafts()||voice?.isActive()||elementEditor.isEditing()||feedbackSending||[...feedbackDrafts.values()].some(draft=>draft.feedback?.trim()||draft.voice_segments?.length)){
      event.preventDefault();toast('Send or clear your current draft before switching conversations.',true);
    }
  });

  const draftStore=window.SlideDrafts.create(nativeChat
    ? {keys:()=>[],getItem:()=>null,setItem:()=>{},removeItem:()=>{}}
    : {keys:()=>Object.keys(localStorage),getItem:key=>localStorage.getItem(key),setItem:(key,value)=>localStorage.setItem(key,value),removeItem:key=>localStorage.removeItem(key)});
  const drafts=draftStore.notes;
  const feedbackDrafts=draftStore.feedback;
  const feedbackDraft=()=>feedbackDrafts.get(chatKey());
  const draftRecovery=new Map();
  let reviewingDraft=false;
  let voice=null, voiceFeedback=null, editingVoiceSegment=false, voiceRecordingBase=null;
  const {targetsOf,groupTargets,selectTargets,isAdditive}=window.SlideSelection;
  const {svg,brand,button:iconButton}=window.SlideIcons;
  const quickAccess=window.ProjectQuickAccess.create({menu:$('workspace-menu'),button:$('workspace-menu-button')});
  let recentDeck=null;
  const upwardArrow='<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>';
  for(const [id,icon,label,show] of [
    ['instructions-button','rules','Instructions',true],['reload-instructions','refresh','Reload saved instructions',false],['close-instructions','close','Close',false],['save-instructions','save','Save',true],
    ['share-artifact','share','Share presentation',false],['view-artifact','fullscreen','Focus view',false],
    ['hide-slide','eye','Hide slide',false],['objects-button','group','Slide objects',false],
    ['delete-element','trash','Remove element',false],['attach-feedback','attach','Attach files',false],
    ['edit-element-text','edit','Edit text on slide',false],['move-element','move','Move element',false],['align-element','align','Align to slide',false],['commit-element-text','check','Send text change',false],['cancel-element-edit','close','Cancel edit',false],
    ['retry-preview','refresh','Retry loading design',false],['copy-start','copy','Copy agent prompt',true],['copy-agent-prompt','copy','Copy agent prompt',true],
    ['attach-brief','attach','Attach brief files',false],['toggle-design-chat','plus','Add a design',false],['attach-design','attach','Attach reference files',false],['send-design','send','Send design request',false],
    ['new-button','plus','New presentation',true],['connect-button','plug','Agent connection',true],['deck-design-references','attach','Design references',true],
    ['present-link','present','Present',true],['prev-slide','left','Previous slide',false],['next-slide','right','Next slide',false],
    ['save-notes','refresh','Retry saving notes',false],['clear-target','close','Clear element selection',false],
    ['select-parent','group','Select surrounding group',false],['load-update','refresh','Show update',true],
    ['close-connect','close','Close',false],['copy-url','copy','Copy server URL',false],['close-new','close','Close',false],
    ['copy-live-setup','copy','Copy setup prompt',true],['end-review','close','End review',true],
    ['create-button','plus','Create presentation',true]
  ])iconButton($(id),icon,label,show);
  iconButton($('close-notes-conflict'),'close','Close');
  $('objects-button').title='Select slide objects · Cmd/Ctrl/Shift-click to add or remove';$('element-proposal-sent').innerHTML=svg('send');
  let deploymentMode=null;
  let deck=null, slideSections=null, selectedId=null, pendingDeck=null, selectedElement=null, hoverElement=null, toastTimer;
  let deckValidator=null;
  let offlineSaving=false;
  const deckPresence=window.StudioDeckPresence.create({button:$('deck-presence'),panel:$('deck-viewers'),rail:$('slides'),session:window.ArtifactSession,openComment:openWorkComment});
  const canEditShared=()=>!sharedEditor||deck?.access_role==='edit';
  const structureReview=window.StructureReview.create({api,readResponse:readStructureReview,escape,button:$('structure-review-trigger'),dialog:$('structure-review-dialog'),identity:()=>conversation?.person || ''});
  let selectedElements=[],groupEditor=null,inspectedTarget=null;
  let visibilityBusy=false,copyingSlideImage=false,menuSlide=null;
  let orderEpoch=0, selectionEpoch=0;
  let currentTarget=null, noteBaseline='', previewKey='', railSignature='', agentNotesKey='', commentsKey='', commentsSignature='', isLoading=false, feedbackSending=false, draftWarning=false, switchingDeck=false;
  let refreshQueued=false,slideDesignOptions=null,elementAlternatives=null;
  const previewUpdates=window.SlidePreviewUpdates.create({onChange:()=>{syncPreviewUpdates();if(previewUpdates.enabled)void refresh();}});
  function syncPreviewUpdates(){const control=$('auto-update-preview');iconButton(control,'refresh','Auto-update preview');control.setAttribute('aria-pressed',String(previewUpdates.enabled));control.title=previewUpdates.enabled?'Auto-update on · incoming revisions appear automatically':'Auto-update off · choose Show update to load revisions';}
  function previewBusy(){return previewMarquee?.active()||elementEditor.isEditing()||elementEditor.isBusy()||groupEditor?.state().dirty||groupEditor?.state().busy||animationPreview.isPlaying()||!!slideDesignOptions?.isPreviewing()||!!elementAlternatives?.isOpen();}
  function resumePreviewUpdates(){if(pendingDeck&&previewUpdates.enabled&&!previewBusy())void refresh();}
  function proposalBusy(busy){
    if(deck)updateComposer();
    if(!busy&&refreshQueued)void refresh();
  }
  $('auto-update-preview').addEventListener('click',()=>previewUpdates.set(!previewUpdates.enabled));
  syncPreviewUpdates();
  let deckPicker=null, workspaceMenu=null, previewStatusTimer=null, libraryControls=null, draftsAvailable=true;
  const boundPreviewDocuments=new WeakSet();
  let previewMarquee=null;
  const key=()=>`${deck?.id}/${selectedId}`;
  const chatKey=()=>conversationChannel==='private'&&nativeChat?`${key()}/private`:key();
  const slide=()=>deck?.slides.find(item=>item.id===selectedId);
  const presentationLauncher=window.SlidePresentationLauncher.create({button:$('present-link'),getAlternative:presentationAlternative,prepare:async()=>{
    presentationWarmup.cancel();
    if(slideDesignOptions?.isBusy()||elementAlternatives?.isBusy())throw new Error('Wait for the design choice to finish saving before presenting.');
    if(animationPreview.isPlaying())animationPreview.stop();
    retainDraft();
    if(!await noteAutosave.flushAll(deck.id+'/'))throw new Error('Some notes have not saved. Retry or review them before presenting.');
  },onError:message=>toast(message,true),onReturn:(id,preview)=>{void resumeAfterPresentation(id,preview);},onUnavailable:()=>toast('Fullscreen unavailable in this browser. Open Artifact Studio in Chrome or Firefox.',true)});
  const presentationWarmup=window.SlidePresentationWarmup.create({canWarm:()=>!isLoading&&!switchingDeck&&!previewBusy()&&!feedbackSending&&!visibilityBusy&&!copyingSlideImage&&!voice?.isActive()&&!presentationLauncher.isOpen()});
  const starting=()=>deck?.slides.length===1&&slide()?.id==='cover'&&slide()?.revision===1&&['Template draft. Replace with your presentation content.','Your brief is saved. Ready for the first draft.','Tell your agent who this is for and what it should say.'].includes(slide()?.agent.summary);
  const needsBrief=()=>starting()&&!deck.feedback?.length&&!slide()?.feedback?.length;
  const base=()=>`/api/decks/${encodeURIComponent(deck.id)}/slides/${encodeURIComponent(selectedId)}`;
  let elementEditor;
  const elementMenu=window.ElementCommands.menu({doc:document,onError:message=>toast(message,true)});
  const properties=window.ElementProperties.create({container:$('element-properties'),extraControls:$('element-tools'),onDockHeight:height=>$('preview-wrap').style.setProperty('--element-toolbar-space',`${height}px`),getAnchor:()=>selectedElement?window.ElementProperties.frameAnchor(selectedElement.getBoundingClientRect(),$('preview')):null,onPreview:values=>elementEditor.previewProperties(values),onSend:()=>elementEditor.commit(),onCancel:()=>elementEditor.cancel()});
  const workspacePanels=window.WorkspacePanels.create({doc:document,view:window,storage:window.localStorage,kind:'slides'});
  workspacePanels.refresh();
  new MutationObserver(()=>{
    if(inspectedTarget&&chatPanelOpen()&&!elementEditor.isEditing()){
      if(currentTarget===inspectedTarget){
        currentTarget=feedbackDraft()?.target||null;
        restoreSelection();
        renderTarget();
      }
      inspectedTarget=null;
    }
    renderChatTabs();
  }).observe(document.querySelector('.workspace'),{attributes:true,attributeFilter:['class']});
  if(nativeChat)new MutationObserver(renderChatTabs).observe(document.body,{attributes:true,attributeFilter:['class']});
  try{$('notes-panel').open=localStorage.getItem('artifact-studio:notes-open')==='true';}catch{}
  $('notes-panel').addEventListener('toggle',()=>{try{localStorage.setItem('artifact-studio:notes-open',String($('notes-panel').open));}catch{}});
  const sharing=window.ArtifactSharing.create();
  const versions=window.VersionTimeline.create({api,onOpened:(dialog,target)=>{void slideDesignOptions?.history(dialog,target);void elementAlternatives?.history(dialog,target);},onRestored:async target=>{slideDesignOptions?.reset();elementAlternatives?.reset();await start(target.deckId);toast('Version restored.');}});
  function proposalReference(value){
    if(value?.element_option_id)return {element_option_id:value.element_option_id,element_option_name:value.element_option_name,element_context_hash:value.element_context_hash,content_hash:value.content_hash};
    return value?.design_option_id?{design_option_id:value.design_option_id,design_option_name:value.design_option_name,content_hash:value.content_hash}:null;
  }
  function liveProposalContext(){return elementAlternatives?.feedbackContext()||slideDesignOptions?.feedbackContext();}
  function presentationAlternative(){
    const option=liveProposalContext();
    if(option?.element_option_id)return [selectedId,option.element_option_id,option.element_context_hash].join('/');
    if(option?.design_option_id)return [selectedId,option.design_option_id].join('/');
    return null;
  }
  function feedbackDesignContext(){
    const saved=feedbackDraft();
    const pinned=!!(saved?.feedback?.trim()||saved?.target||chatComposer?.hasFiles());
    return pinned?proposalReference(saved):liveProposalContext();
  }
  function prepareProposalSelection(){
    if(draftUncertain())return;
    const previous=feedbackDraft();
    if(!previous?.feedback?.trim()&&!chatComposer.hasFiles()){currentTarget=null;if(previous)feedbackDrafts.set(chatKey(),{...previous,target:null});}
    elementEditor.select(null);properties.clear();selectedElement=null;selectedElements=[];hoverElement=null;
    $('hover-box').hidden=true;$('selection-box').hidden=true;$('group-selection-boxes').replaceChildren();
  }
  function proposalPreviewChanged(proposal){
    if(draftUncertain())return;
    if(!deck||!selectedId)return;
    // A refresh of the inactive controller must not clear the other visible proposal.
    proposal=proposal||liveProposalContext();
    const previous=feedbackDraft();
    if(!previous?.feedback?.trim()&&!previous?.target&&!chatComposer.hasFiles()&&JSON.stringify(proposalReference(previous))!==JSON.stringify(proposal)){
      feedbackDrafts.set(chatKey(),{...previous,feedback:previous?.feedback||'',target:null,slide_id:selectedId,context_slide_id:selectedId,content_hash:proposal?.content_hash||slide().content_hash,design_option_id:proposal?.design_option_id,design_option_name:proposal?.design_option_name,element_option_id:proposal?.element_option_id,element_option_name:proposal?.element_option_name,element_context_hash:proposal?.element_context_hash,request_id:crypto.randomUUID()});
    }
    renderTarget();
  }
  async function proposalDecisionSaved(receipt,target){
    if(deck?.id!==target.deckId)return;retainDraft();const fresh=await api(`/api/decks/${encodeURIComponent(target.deckId)}`);if(deck?.id!==target.deckId)return;
    deck=fresh;pendingDeck=null;$('update-banner').hidden=true;renderRail();render();updateComposer();
  }
  slideDesignOptions=window.SlideDesignOptions?.create({api,
    getContext:()=>deck&&slide()?{deckId:deck.id,slideId:selectedId,item:slide()}:null,
    activate:async id=>id===selectedId?true:choose(id),
    beforePreview:async()=>{if(feedbackSending||switchingDeck||visibilityBusy||slideActions.isBusy())return false;if(elementAlternatives&&!await elementAlternatives.finish())return false;if(!await finishEdits())return false;await voice?.stop();retainDraft();prepareProposalSelection();animationPreview.stop();return true;},
    canDecide:canEditShared,
    beforeDecide:async()=>{if(feedbackSending||switchingDeck||visibilityBusy||slideActions.isBusy())return false;if(!await finishEdits())return false;await voice?.stop();retainDraft();return await noteAutosave.flush(key());},
    afterDecision:proposalDecisionSaved,
    onBusy:proposalBusy,
    onPreview:proposalPreviewChanged,notify:toast
  });
  elementAlternatives=window.ElementAlternatives?.create({api,
    activate:async id=>id===selectedId?true:choose(id),
    getContext:()=>deck&&slide()?{deckId:deck.id,slideId:selectedId,item:slide()}:null,
    beforePreview:async()=>{if(feedbackSending||switchingDeck||visibilityBusy||slideActions.isBusy()||slideDesignOptions?.isBusy())return false;if(!await finishEdits())return false;await voice?.stop();retainDraft();slideDesignOptions?.dismiss();prepareProposalSelection();animationPreview.stop();return true;},
    canDecide:canEditShared,
    beforeDecide:async()=>{if(feedbackSending||switchingDeck||visibilityBusy||slideActions.isBusy())return false;if(!await finishEdits())return false;await voice?.stop();retainDraft();return await noteAutosave.flush(key());},
    afterDecision:async(receipt,target)=>{await proposalDecisionSaved(receipt,target);if(selectedId===target.slideId&&slide()?.content_hash===receipt.content_hash)void markOpened();},onPreview:(proposal,state)=>{proposalPreviewChanged(proposal);if(state?.stale)animationPreview.reset();else animationPreview.bind();},stopPlayback:()=>animationPreview.stop(),isPlaying:()=>animationPreview.isPlaying(),onBusy:proposalBusy,notify:toast,
    openSlideDesigns:()=>slideDesignOptions?.open(),
    onRequestRefresh:group=>{if(!$('feedback-text').value.trim()&&!chatComposer.hasFiles()&&!voiceFeedback.segments().length){
      $('feedback-text').value=`Please refresh the ${group.label.toLowerCase()} options for the current slide design.`;
      currentTarget=null;feedbackDrafts.set(chatKey(),{feedback:$('feedback-text').value,target:null,slide_id:selectedId,context_slide_id:selectedId,content_hash:slide().content_hash,request_id:crypto.randomUUID()});retainDraft();
    }else toast('Your draft is preserved. Finish it before asking to refresh.');workspacePanels.exitView();document.querySelector('.workspace-panel-toggle.panel-right[aria-expanded=false]')?.click();$('feedback-text').focus();updateComposer();}
  });
  iconButton($('version-history'),'history','Version history');
  $('version-history').addEventListener('click',async()=>{if(!slide()||switchingDeck||elementAlternatives&&!await elementAlternatives.finish()||!await finishEdits()||!await noteAutosave.flush(key()))return;retainDraft();animationPreview.stop();versions.open({kind:'slide',deckId:deck.id,slideId:selectedId,title:slide().title,readOnly:!canEditShared()});});
  $('share-artifact').addEventListener('click',async()=>{if(!deck||elementAlternatives&&!await elementAlternatives.finish()||!await finishEdits())return;void sharing.open({scope:'artifact',id:deck.id,title:deck.title,presentation:true,...window.ArtifactSharing.slideCounts(deck.slides)});});
  $('view-artifact').addEventListener('click',async()=>{if(!deck || !await finishEdits())return;animationPreview.stop();workspacePanels.enterView();});
  function importedTextPath(element){
    const article=element?.closest('article.slide[data-pptx-width][data-pptx-height]');
    if(!article)return null;
    const path=[];for(let node=element;node!==article;node=node.parentElement){if(!node?.parentElement)return null;path.unshift([...node.parentElement.children].indexOf(node));}
    return path.length?path:null;
  }
  function importedShapeIndex(element){
    const article=element?.parentElement;
    if(!article?.matches('article.slide[data-pptx-width][data-pptx-height]')||!element.hasAttribute('data-pptx-object')||element.hasAttribute('data-pptx-group')||element.querySelector(':scope > [data-pptx-object]'))return null;
    return [...article.children].indexOf(element);
  }
  elementEditor=window.SlideEdits.create({
    properties,
    tools:$('element-tools'),selectionBox:$('selection-box'),deleteButton:$('delete-element'),rotationInput:$('rotate-element'),editButton:$('edit-element-text'),moveButton:$('move-element'),alignButton:$('align-element'),alignMenu:$('element-align-menu'),commitButton:$('commit-element-text'),cancelButton:$('cancel-element-edit'),sentBadge:$('element-proposal-sent'),
    anchor:()=>({deck_id:deck.id,slide_id:selectedId,content_hash:slide().content_hash,expected_hash:slide().expected_hash,imported_path:importedTextPath(selectedElement),imported_index:importedShapeIndex(selectedElement),target:structuredClone(currentTarget)}),
    directText:()=>canEditShared()&&!!importedTextPath(selectedElement),
    directShape:()=>canEditShared()&&importedShapeIndex(selectedElement)!==null,
    getFeedbackMode:()=>'live',
    onSend:async({deck_id,slide_id,content_hash,expected_hash,imported_path,imported_index,target,message,request_id,edit_intent,expected_mode})=>{
      if(imported_path&&edit_intent.action==='replace_text'&&canEditShared()){
        await api(`/api/decks/${encodeURIComponent(deck_id)}/slides/${encodeURIComponent(slide_id)}/imported-text`,{expected_hash,request_id,path:imported_path,text:edit_intent.values.text});
        setTimeout(()=>{void refresh(true);},0);toast('Text saved.');return {direct:true};
      }
      if(imported_index!==null&&imported_index!==undefined&&edit_intent.values.direct_transform&&canEditShared()){
        const {dx,dy,rotation}=edit_intent.values.direct_transform;
        await api(`/api/decks/${encodeURIComponent(deck_id)}/slides/${encodeURIComponent(slide_id)}/imported-transform`,{expected_hash,request_id,index:imported_index,dx,dy,rotation});
        setTimeout(()=>{void refresh(true);},0);toast('Shape saved.');return {direct:true};
      }
      const result=await postFeedback(`/api/decks/${encodeURIComponent(deck_id)}/slides/${encodeURIComponent(slide_id)}/feedback`,{message,content_hash,target,request_id,edit_intent},expected_mode);
      const released=true;
      await refresh();toast(deck?.workflow?.agent_waiting?'Sent to agent.':'Saved for agent.');
      return {deck_id,slide_id,event_id:Number(result.event_id),released};
    },
    deliveryStatus:submission=>{if(!submission)return 'released';const comments=deck?.id===submission.deck_id?deck.slides.find(item=>item.id===submission.slide_id)?.feedback||[]:[];if(comments.some(item=>item.author==='agent'&&item.reply_to===submission.event_id))return 'answered';const event=comments.find(item=>item.event_id===submission.event_id);return (event?.released??submission.released)?'released':'queued';},
    onChange:element=>{if(!$('edit-agent-recovery').hidden)renderAgentRecovery();queueMicrotask(resumePreviewUpdates);placeBox($('selection-box'),element);if(!element)return;const rect=element.getBoundingClientRect(),frame=$('preview').contentDocument.documentElement,tools=$('element-tools');tools.style.left=`${Math.max(6,Math.min(rect.left,frame.clientWidth-tools.offsetWidth-6))}px`;tools.style.top=`${rect.top-tools.offsetHeight-36>=6?rect.top-tools.offsetHeight-36:Math.min(frame.clientHeight-tools.offsetHeight-6,rect.bottom+10)}px`;},
    onError:(message,error)=>{
      if(!error?.agentRequired){toast(message,true);return;}
      $('edit-agent-recovery').hidden=false;
      renderAgentRecovery();
    },blocked:()=>feedbackSending||switchingDeck||visibilityBusy||slideActions.isBusy()||slideDesignOptions?.isPreviewing()||slideDesignOptions?.isBusy()||elementAlternatives?.isOpen()||elementAlternatives?.isBusy()||groupEditor?.state().dirty||groupEditor?.state().canRedo||groupEditor?.state().sent
  });
  for(const button of $('element-align-menu').querySelectorAll('[data-align]'))iconButton(button,`align${button.dataset.align[0].toUpperCase()+button.dataset.align.slice(1)}`,button.getAttribute('aria-label'));
  const animationPreview=window.SlideAnimationPreview.create({
    button:$('play-animations'),frame:$('preview'),wrap:$('preview-wrap'),
    documentFor:html=>previewDocument({...slide(),html},deck.id),
    interactiveContent:()=>slide()?.interactive_html||'',
    canSeek:()=>!feedbackSending&&!draftUncertain()&&!elementEditor.isEditing()&&!elementEditor.isBusy()&&!groupEditor?.state().dirty&&!liveProposalContext(),
    draftTarget:()=>feedbackDraft()?.content_hash===slide()?.content_hash?feedbackDraft()?.target:null,
    onStep:(step,point)=>setTarget(step===null?null:{...stepAnchor(step),...point},{retarget:true,focus:!!point}),
    onState:playing=>{if(!playing)queueMicrotask(resumePreviewUpdates);$('objects-button').disabled=playing||!$('preview').dataset.loadToken?.endsWith('-ready');$('element-tools').inert=playing;if(playing&&$('object-panel').matches(':popover-open'))$('object-panel').hidePopover();const play=$('play-current-preview');play.disabled=$('play-animations').disabled;play.textContent=playing?'Stop preview':'Play current slide';},
    onError:message=>toast(message,true)
  });
  $('play-current-preview').addEventListener('click',()=>$('play-animations').click());

  const chatComposer=window.SlideChatComposer.create({
    form:$('feedback-form'),input:$('feedback-text'),attachButton:$('attach-feedback'),fileInput:$('feedback-file-input'),filesList:$('feedback-files'),error:$('feedback-error'),status:$('feedback-upload-status'),key:chatKey,escape,svg,
    onChange:()=>{if(deck&&selectedId&&!draftUncertain()){retainDraft();const draft=feedbackDraft();if(draft)draft.request_id=crypto.randomUUID();draftStore.persist();}updateComposer();}
  });
  const hasDeckFileDrafts=()=>deck?.slides.some(item=>{
    const slideKey=`${deck.id}/${item.id}`;
    return chatComposer.hasFiles(slideKey)||(nativeChat&&chatComposer.hasFiles(slideKey+'/private'));
  });

  /** Reconnecting never resubmits an edit or a private message on the user's behalf. */
  function renderAgentRecovery(){
    if(!nativeChat)return;
    const edit=$('edit-agent-recovery'),draft=$('feedback-agent-recovery');
    if(!elementEditor.isEditing())edit.hidden=true;
    draft.hidden=!waitingForAgent.has(chatKey());
    for(const panel of [edit,draft]){
      if(panel.hidden)continue;
      const agent=ownChatAgent(),allowed=conversation?.access?.role==='edit';
      const message=agent?'':!allowed?'You need edit access to connect an agent.':
        panel===draft?'Your draft is private. Connect an agent to send it.':'Connect your agent to send this edit.';
      const status=panel.querySelector('[role=status]');
      if(status.textContent!==message)status.textContent=message;
      panel.querySelector('[data-connect-agent]').hidden=!!agent||!allowed;
      const retry=panel.querySelector('[data-retry-agent]');
      retry.hidden=!allowed;
      retry.disabled=!agent||(panel===draft?$('send-feedback').disabled:elementEditor.isBusy());
    }
  }
  for(const button of document.querySelectorAll('[data-connect-agent]')){
    button.addEventListener('click',()=>{
      const id=deck?.id;
      $('connect-button').click();
      document.querySelector('.studio-agent[open]')?.addEventListener('close',async()=>{
        try{await refreshConversation(id);}catch(error){toast(error.message,true);}
        if(button.isConnected&&button.closest('.agent-recovery:not([hidden])')){
          (button.hidden?button.parentElement.querySelector('[data-retry-agent]'):button).focus();
        }
      },{once:true});
    });
  }
  $('edit-agent-recovery').querySelector('[data-retry-agent]').addEventListener('click',()=>void elementEditor.commit());

  const slideQuestions=window.SlideQuestions.create({api:async(path,body)=>{const id=deck?.id;if(!id)throw new Error('Presentation unavailable.');await ensureLive(id);return api(path,body);},escape,svg,avatar:chatAvatar,deliveryMode:()=>'live',onRefresh:async(answer,deckId,slideId)=>{if(answer&&deck?.id===deckId){const target=deck.slides.find(item=>item.id===slideId);if(target&&!target.feedback.some(item=>item.event_id===answer.event_id))target.feedback.push(answer);renderRail();renderComments(slide());}await refresh();}});
  $('chat-question-status').addEventListener('click',()=>slideQuestions.jump($('feedback-list')));

  voiceFeedback=window.SlideVoiceFeedback.create({
    drafts:feedbackDrafts,key:chatKey,
    context:()=>deck&&slide()?{slide_id:selectedId,context_slide_id:selectedId,content_hash:feedbackDesignContext()?.content_hash||(currentTarget?feedbackDraft()?.content_hash||slide().content_hash:slide().content_hash),target:currentTarget,...(feedbackDesignContext()||{})}:null,
    persist:persistDrafts,
    onChange:draftKey=>{if(draftKey===chatKey()){if(!editingVoiceSegment)renderVoiceFeedback();updateComposer();}}
  });
  voice=window.slideVoice=window.SlideVoice.create({onIdle:input=>{if(input===$('feedback-text'))voiceRecordingBase=null;syncVoiceChrome();updateComposer();resumePreviewUpdates();}});
  const feedbackVoice=voice.register($('feedback-text'),{
    capture:()=>{retainDraft();if(!voice.isActive($('feedback-text')))voiceRecordingBase=new Set(voiceFeedback.segments().map(item=>item.request_id));return voiceFeedback.capture();},
    insert:(text,context)=>voiceFeedback.insert(text,context),
    available:context=>!feedbackSending&&!draftUncertain()&&voiceFeedback.available(context),visible:()=>!!deck,label:'Your feedback'
  });
  $('feedback-form').querySelector('.compose-actions').insertBefore(feedbackVoice.controls,$('send-feedback'));
  document.addEventListener('voice-input-state',event=>{
    if(event.detail?.input===$('feedback-text')){
      if(event.detail.active&&voiceRecordingBase===null)voiceRecordingBase=new Set(voiceFeedback.segments().map(item=>item.request_id));
      syncVoiceChrome(event.detail.phase);
    }
    updateComposer();
  });
  $('cancel-feedback-voice').innerHTML=svg('close');
  $('stop-feedback-voice').innerHTML='<span aria-hidden="true"></span>';
  $('send-feedback-voice').innerHTML=upwardArrow;
  for(let index=0;index<28;index++){const dot=document.createElement('span');dot.style.setProperty('--voice-dot',index);dot.setAttribute('aria-hidden','true');$('feedback-recording').querySelector('.voice-listening-dots').append(dot);}
  function syncVoiceChrome(phase=''){
    const active=!!voice?.isActive($('feedback-text')),bar=$('feedback-recording');
    bar.hidden=!active;$('feedback-form').classList.toggle('is-recording',active);
    bar.classList.toggle('is-finishing',phase!=='listening');$('send-feedback-voice').disabled=phase!=='listening';
    bar.querySelector('[role=status]').setAttribute('aria-label',phase==='listening'?'Listening':phase==='waiting'?'Waiting for microphone':phase==='starting'?'Starting microphone':'Finishing dictation');
    const label='Send dictated feedback';
    $('send-feedback-voice').setAttribute('aria-label',label);$('send-feedback-voice').title=label;voice?.refresh();
  }
  $('stop-feedback-voice').addEventListener('click',async()=>{await feedbackVoice.stop();syncVoiceChrome();updateComposer();});
  $('cancel-feedback-voice').addEventListener('click',()=>{
    const retained=voiceRecordingBase||new Set();feedbackVoice.cancel();voiceRecordingBase=null;
    for(const segment of voiceFeedback.segments())if(!retained.has(segment.request_id))voiceFeedback.remove(segment.request_id);
    renderVoiceFeedback();syncVoiceChrome();
  });
  $('send-feedback-voice').addEventListener('click',async()=>{
    const draftKey=chatKey(),mode=deck?.workflow?.mode,completed=await feedbackVoice.stop();syncVoiceChrome();
    if(draftKey!==chatKey())return;
    if(deck?.workflow?.mode!==mode){toast('Feedback mode changed. Review the current setting before sending.');return;}
    if(!completed){toast('Recording ended without sending. Review your draft before sending.');return;}
    $('feedback-form').requestSubmit();
  });
  /** Each dictated section is editable, with its original selection and revision retained. */
  function renderVoiceFeedback(){
    const panel=$('voice-feedback-segments'),segments=voiceFeedback?.segments()||[];
    panel.hidden=!segments.length;panel.inert=draftUncertain();
    const signature=segments.map(item=>item.request_id).join('/');
    if(panel.dataset.signature!==signature){
      panel.dataset.signature=signature;panel.replaceChildren();
      for(const segment of segments){
        const row=document.createElement('div');row.className='voice-segment';row.dataset.voiceSegment=segment.request_id;
        const header=document.createElement('div');header.className='voice-segment-heading';
        const label=document.createElement('span');label.textContent=segment.element_option_name?'Option · '+segment.element_option_name:segment.design_option_name?'Design · '+segment.design_option_name:segment.target?.label||'Whole slide';label.title=targetsOf(segment.target).map(item=>item.label).join(' · ')||'Whole slide';
        const remove=document.createElement('button');remove.type='button';remove.dataset.removeVoiceSegment=segment.request_id;remove.innerHTML=svg('close');remove.setAttribute('aria-label',`Remove dictated feedback for ${label.textContent}`);
        header.append(label,remove);
        const input=document.createElement('textarea');input.className='voice-feedback-text';input.rows=1;input.maxLength=10000;input.value=segment.message;input.setAttribute('aria-label',`Dictated feedback for ${label.textContent}`);
        const context=document.createElement('small');context.className='voice-segment-context';context.textContent='Earlier version · original selection retained';context.hidden=!!segment.design_option_id||!!segment.element_option_id||segment.content_hash===slide()?.content_hash;
        row.append(header,input,context);panel.append(row);voice?.register(input,{controlsHost:header,visible:()=>true});
      }
    }
    for(const row of panel.querySelectorAll('[data-voice-segment]')){
      const segment=segments.find(item=>item.request_id===row.dataset.voiceSegment),input=row.querySelector('textarea');
      if(segment&&input!==document.activeElement)input.value=segment.message;
      row.querySelector('.voice-segment-context').hidden=segment?.content_hash===slide()?.content_hash;
      input.disabled=feedbackSending||draftUncertain();row.querySelector('button').disabled=feedbackSending||draftUncertain();
    }
    voice?.refresh();
  }
  $('voice-feedback-segments').addEventListener('input',event=>{
    const input=event.target.closest('.voice-feedback-text'),row=input?.closest('[data-voice-segment]');if(!row||feedbackSending||draftUncertain())return;
    if(voice.isActive($('feedback-text')))void voice.stop();editingVoiceSegment=true;
    try{const id=voiceFeedback.edit(row.dataset.voiceSegment,input.value);if(id){row.dataset.voiceSegment=id;row.querySelector('button').dataset.removeVoiceSegment=id;$('voice-feedback-segments').dataset.signature=voiceFeedback.segments().map(item=>item.request_id).join('/');}}
    finally{editingVoiceSegment=false;}
  });
  $('voice-feedback-segments').addEventListener('click',async event=>{
    const button=event.target.closest('[data-remove-voice-segment]');if(!button||feedbackSending||draftUncertain())return;await voice.stop();voiceFeedback.remove(button.dataset.removeVoiceSegment);
  });

  /** Report save and conflict results without interrupting the review flow. */
  function toast(message,error=false,action=null){clearTimeout(toastTimer);$('toast').textContent=message;if(action){const button=document.createElement('button');button.type='button';button.textContent=action.label;button.addEventListener('click',async()=>{button.disabled=true;try{await action.run();}catch(error){toast(error.message,true);}});$('toast').append(button);}$('toast').classList.toggle('error',error);$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,error||action?8000:3500);}
  /** Exchange JSON with the local server and surface actionable error messages. */
  async function apiResponse(url,body,options={}){
    const response=await fetch(studioPath(url),body===undefined?options:{...options,method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    window.ArtifactSession?.observe(response);
    if(response.status===403||response.status===404&&body===undefined){const match=url.match(/^\/api\/decks\/([^/?]+)(?:\/|$)/);if(match)try{OfflineClient.blockDeck(decodeURIComponent(match[1]));}catch{}}
    window.ArtifactSession?.assertActive();
    return response;
  }
  async function responseJson(response){
    const result=await response.json();
    if(!response.ok){
      const error=new Error(typeof result.detail==='string'?result.detail:JSON.stringify(result.detail));
      error.status=response.status;
      throw error;
    }
    return result;
  }
  async function api(url,body,options={}){
    return responseJson(await apiResponse(url,body,options));
  }
  async function readStructureReview(url,validator){
    const response=await apiResponse(url,undefined,{cache:'no-store',headers:validator?{'If-None-Match':validator}:undefined});
    if(response.status===304)return {result:null,validator};
    return {result:await responseJson(response),validator:response.headers.get('ETag')};
  }
  /** Keep conditional validators in memory and never persist shared slide bodies. */
  async function readDeck(id,validator=null){
    const response=await apiResponse(`/api/decks/${encodeURIComponent(id)}`,undefined,{
      cache:'no-store',
      headers:validator?{'If-None-Match':validator}:undefined,
    });
    if(response.status===304)return {snapshot:null,validator};
    return {snapshot:await responseJson(response),validator:response.headers.get('ETag')};
  }
  function conversationWorkflow(){
    return {mode:'live',pending:conversation?.draftCount||0,agent_waiting:ownChatAgent()?.status==='listening'};
  }
  const chatChannels=['shared','private'];
  const chatPanelOpen=()=>!document.querySelector('.workspace').matches('.panels-right-closed,.is-sorter')&&!document.body.classList.contains('workspace-clean-view');
  /** Show the next available conversation without changing the slide or its draft. */
  function unreadSlides(channel){
    const seen=seenChat.get(deck.id)?.[channel],incoming=conversation?.incomingCursors?.[channel];
    if(!seen||!incoming)return [];
    return Object.entries(incoming).filter(([target,cursor])=>cursor>(seen[target]||0))
      .map(([target,cursor])=>({id:target||deck.slides[0]?.id,cursor}))
      .filter(item=>deck.slides.some(slide=>slide.id===item.id))
      .sort((a,b)=>a.cursor-b.cursor);
  }
  function markUnreadSlides(unread){
    for(const button of $('slides').querySelectorAll('.slide-thumb')){
      const label=unread.get(button.dataset.id)?.join(' and ');
      let badge=button.querySelector('.thumb-unread');
      if(!label){
        if(badge){badge.remove();button.setAttribute('aria-label',button.title);}
        continue;
      }
      const description='Unread '+label+' messages';
      if(!badge){
        badge=document.createElement('span');
        badge.className='thumb-unread';
        badge.setAttribute('aria-hidden','true');
        badge.innerHTML=svg('chat');
        button.querySelector('.dot').before(badge);
      }
      badge.title=description;
      button.setAttribute('aria-label',button.title+' · '+description);
    }
  }
  function renderChatTabs(){
    if(!nativeChat||!deck)return;
    const seen=seenChat.get(deck.id);
    const open=chatPanelOpen();
    const coversUnanchored=selectedId===deck.slides[0]?.id;
    if(seen&&open){
      const shown=seen[conversationChannel];
      for(const message of conversation?.messages||[]){
        if(!message.released||message.author===conversation.person)continue;
        const target=message.target?.slide_id||'';
        if(target===selectedId||(!target&&coversUnanchored))shown[target]=Math.max(shown[target]||0,message.cursor);
      }
    }
    const marked=new Map(),jump=$('next-unread-chat');
    for(const channel of chatChannels){
      const tab=$('chat-tab-'+channel),active=channel===conversationChannel;
      const targets=unreadSlides(channel),unread=targets.length>0;
      for(const id of new Set(targets.map(item=>item.id))){
        if(!marked.has(id))marked.set(id,[]);
        marked.get(id).push(channel==='shared'?'Shared':'Agent');
      }
      if(active){
        jump.hidden=!unread;
        if(unread)jump.textContent='Next unread · Slide '+(deck.slides.findIndex(item=>item.id===targets[0].id)+1);
      }
      tab.setAttribute('aria-selected',String(active));
      tab.setAttribute('aria-label',(channel==='shared'?'Shared':'Agent')+(unread?', unread messages':''));
      tab.tabIndex=active?0:-1;
      tab.querySelector('.chat-unread-dot').hidden=!unread;
    }
    markUnreadSlides(marked);
    $('private-chat-label').hidden=conversationChannel!=='private';
    $('feedback-list').setAttribute('role','tabpanel');
    $('feedback-list').setAttribute('aria-labelledby','chat-tab-'+conversationChannel);
  }
  async function selectChatChannel(channel){
    if(!chatChannels.includes(channel)||!deck)return false;
    if(channel===conversationChannel)return true;
    if(feedbackSending||switchingDeck||voice?.isActive()||elementEditor.isEditing()||elementEditor.isBusy()||groupEditor.state().dirty){
      toast('Finish the current edit, recording or send before switching conversations.',true);
      return false;
    }
    retainDraft();
    conversationChannel=channel;
    conversationRead++;
    if(conversation)conversation={...conversation,messages:[],draftCount:0};
    commentsSignature='';
    render();
    const draft=feedbackDraft(),target=draft?.content_hash===slide()?.content_hash?draft.target:null;
    if(target?.step!=null||animationPreview.currentStep()!==null){
      animationPreview.seek(target?.step??null,{notify:false,anchor:target});
    }
    await refreshConversation(deck.id);
    return true;
  }
  async function refreshConversation(id){
    // An acknowledgement from the previous deck must not supersede the current read.
    if(deck?.id!==id||(!collaborationChat&&!window.StudioInvitation?.available))return;
    const request=++conversationRead,channel=conversationChannel;
    const result=await scopedChat.read(id,{channel});
    if(request!==conversationRead||channel!==conversationChannel||deck?.id!==id)return;
    if(conversationDeck===id&&conversation){
      const ids=new Set(result.messages.map(message=>message.id));
      result.messages.unshift(...conversation.messages.filter(message=>!ids.has(message.id)&&message.cursor<result.messages[0]?.cursor));
    }
    conversation=result;conversationDeck=id;unreadMentions=result.mentions;
    if(collaborationChat)listenerUnverified=false;
    deckPresence.setAgents(id,result.agents);
    void structureReview.sync(id,result.access.role==='edit');
    if(!seenChat.has(id)){
      const {shared={},private:agent={}}=result.incomingCursors;
      seenChat.set(id,{shared:{...shared},private:{...agent}});
    }
    const mentionButton=$('unread-mentions'),count=result.mentions.length;
    mentionButton.hidden=!count;mentionButton.textContent=`@ ${count}`;
    mentionButton.setAttribute('aria-label',`${count} unread mention${count===1?'':'s'}`);
    renderComments(slide());
    if(collaborationChat){deck.workflow=conversationWorkflow();renderWorkflow();updateComposer();}
    return true;
  }
  /** Check the visible chat independently of slide updates and editing activity. */
  async function checkActiveChat(id){
    if(switchingDeck||isLoading||deck?.id!==id||conversationDeck!==id||!conversation||!chatPanelOpen())return;
    const channel=conversationChannel,read=conversationRead;
    if(!await scopedChat.hasUpdates(id,channel,conversation.historyCursor))return;
    if(!document.hidden&&deck?.id===id&&conversationChannel===channel&&conversationRead===read&&chatPanelOpen()){
      await refreshConversation(id);
    }
  }
  function currentComments(item){
    const original=window.SlideConversations.forSlide(deck,item.id);
    // The default owner's old review history remains in their Agent tab.
    const legacy=sharedEditor||(nativeChat&&conversationChannel==='shared')?[]:original;
    if(conversationDeck!==deck.id)return legacy;
    const scoped=(conversation?.messages||[]).filter(message=>message.target?.slide_id===item.id||(!message.target?.slide_id&&item.id===deck.slides[0]?.id)).map(message=>({
      event_id:-message.id, author:message.author===message.person?'user':'agent',
      name:message.author===message.person?(message.person===conversation.person?'You':message.author_name):(conversation.agents.find(agent=>agent.id===message.author)?.name||'Agent'),
      collaborator:message.author===message.person&&message.person!==conversation.person,
      mentioned:message.mentioned,agentRequest:nativeConversation.agentRequest(message),
      agentRecipient:conversation.agents.find(agent=>agent.id===message.assigned)?.name,
      created_at:new Date(message.created*1000).toISOString(),...nativeConversation.displayEdit(message),
      released:message.released,reply_to:message.reply_to?-message.reply_to:null,
      target:message.target?.kind==='slide'&&message.target.step==null?null:message.target,slide_id:item.id,content_hash:message.slide_content_hash,files:message.files||[],scoped:true,
      ...(message.proposal?.kind==='design'?{design_option_id:message.proposal.option_id,design_option_name:message.proposal.name}:{}),
      ...(message.proposal?.kind==='element'?{element_option_id:message.proposal.option_id,element_option_name:message.proposal.name}:{}),
    }));
    return [...legacy,...scoped];
  }
  /** Change future delivery only for an explicit send; previously saved messages stay private. */
  async function ensureLive(id){
    if(!id||deck?.id!==id)throw new Error('The presentation changed. Review your draft before sending.');
    if((collaborationChat?legacyWorkflow:deck.workflow)?.mode==='live')return;
    const workflow=await api('/api/decks/'+encodeURIComponent(id)+'/feedback-mode',{mode:'live'});
    if(deck?.id!==id)throw new Error('The presentation changed. Review your draft before sending.');
    if(collaborationChat)legacyWorkflow=workflow;else deck.workflow=workflow;renderWorkflow();
  }
  /** Guard the delivery mode shown for a feedback action without discarding an uncertain retry. */
  async function postFeedback(url,body,expectedMode=deck?.workflow?.mode){
    const id=deck?.id;
    const step=animationPreview.currentStep();
    if(step!==null&&body.edit_intent&&body.target&&body.target.step==null&&body.content_hash===slide()?.content_hash&&!body.design_option_id&&!body.element_option_id){
      body={...body,target:{...body.target,step}};
    }
    if(collaborationChat){
      const match=url.match(/^\/api\/decks\/([^/]+)\/slides\/([^/]+)\/feedback$/);
      const channel=conversationChannel;
      if(conversationDeck!==id&&body.edit_intent)await refreshConversation(id);
      if(!commentAllowed()||conversationDeck!==id||channel!==conversationChannel||(match&&decodeURIComponent(match[1])!==id))throw new Error('This conversation is unavailable.');
      const forAgent=body.edit_intent||body.ask_agent||conversationChannel==='private';
      const assigned=forAgent?(body.agent_id||ownChatAgent()?.id||''):'';
      const slideId=match?decodeURIComponent(match[2]):body.context_slide_id||selectedId;
      const proposal=body.design_option_id?{kind:'design',option_id:body.design_option_id}:body.element_option_id?{kind:'element',option_id:body.element_option_id,context_hash:body.element_context_hash}:null;
      const sent=await collaborationChat.send(id,{message:body.message,files:body.files,requestId:body.request_id,contentHash:conversation.contentHash,slideContentHash:body.content_hash,slideId,proposal,target:body.target,editIntent:body.edit_intent,channel,assigned,forAgent,includeSharedContext:body.ask_agent&&!body.agent_generation,collaboratorRequestGeneration:body.agent_generation});
      if(deck?.id===id&&conversationDeck===id&&conversationChannel===channel&&conversation&&!conversation.messages.some(message=>message.id===sent.id)){
        // A history request started before the save may still hold the old conversation.
        conversationRead++;
        conversation.messages=[...conversation.messages,sent].sort((a,b)=>a.cursor-b.cursor).slice(-100);
        deck.workflow=conversationWorkflow();
        renderComments(slide());
        renderWorkflow();
      }
      return {event_id:-sent.id};
    }
    const {ask_agent:_askAgent,agent_id:_agentId,agent_generation:_agentGeneration,...feedback}=body;
    await ensureLive(id);
    try{return await api(url,{...feedback,expected_mode:'live'});}
    catch(error){if(error.status===409 && id)try{await refreshWorkflow(id);}catch{}throw error;}
  }
  /** An uncertain write must be acknowledged with its original payload and ID. */
  function draftUncertain(){
    const draft=feedbackDraft();
    return [draft?.request_id,...(voiceFeedback?.segments()||[]).map(segment=>segment.request_id)]
      .some(requestId=>requestId&&collaborationChat?.hasPendingRequest?.(deck?.id,requestId));
  }
  /** Retain unsent per-slide feedback and notes when switching between slides. */
  function retainDraft(){
    if(!deck||!selectedId)return;
    const note=noteAutosave.state(key());
    if(note)drafts.set(key(),note.draft||{});
    if(draftUncertain())return;
    const previous=feedbackDraft(),value=$('feedback-text').value;
    const target=inspectedTarget&&currentTarget===inspectedTarget?previous?.target:currentTarget;
    const hasContext=previous?.feedback?.trim()||previous?.target||(chatComposer.hasFiles()&&previous?.content_hash);
    const designContext=hasContext?proposalReference(previous):liveProposalContext();
    const agentId=nativeChat&&conversationChannel==='shared'?$('chat-recipient').value:'';
    const askAgent=!!agentId;
    const recipientAgent=sharedAgents().find(agent=>agent.id===agentId);
    const agentGeneration=previous?.agent_id===agentId?previous.agent_generation:(!recipientAgent?.mine?recipientAgent?.collaborator_request_generation:undefined);
    const unchanged=previous?.agent_generation===agentGeneration&&previous?.feedback===value&&!!previous?.ask_agent===askAgent&&(previous?.agent_id||'')===agentId&&JSON.stringify(previous?.target)===JSON.stringify(target);
    feedbackDrafts.set(chatKey(),{...previous,feedback:value,ask_agent:askAgent||undefined,agent_id:agentId||undefined,agent_generation:agentGeneration,target,slide_id:previous?.slide_id||selectedId,context_slide_id:hasContext?previous.context_slide_id:selectedId,content_hash:hasContext?previous.content_hash:(designContext?.content_hash||slide().content_hash),design_option_id:designContext?.design_option_id,design_option_name:designContext?.design_option_name,element_option_id:designContext?.element_option_id,element_option_name:designContext?.element_option_name,element_context_hash:designContext?.element_context_hash,request_id:unchanged&&previous?.request_id?previous.request_id:crypto.randomUUID()});
    persistDrafts();
  }
  /** Reviewing never changes a draft's original anchors or sends it. */
  function recoveryState(){
    const state=window.SlideDraftRecovery.state(feedbackDraft(),slide(),draftRecovery.get(chatKey()),voiceFeedback?.segments()||[],chatComposer.hasFiles());
    // Collaborator comments may intentionally retain their original revision.
    if((!collaborationChat||state.draft?.design_option_id||state.draft?.element_option_id||conversationChannel==='shared'&&!state.draft?.ask_agent)&&!draftRecovery.get(chatKey())?.conflict)state.stale=false;
    state.uncertain=draftUncertain();
    if(state.uncertain)state.stale=false;
    return state;
  }
  function renderDraftRecovery(){
    const state=recoveryState(),locked=feedbackSending||switchingDeck||reviewingDraft||voice?.isActive();
    $('draft-recovery').hidden=!state.stale&&!state.uncertain;
    $('review-draft-slide').hidden=state.uncertain||state.reviewed;
    $('draft-recovery-message').textContent=state.uncertain?'Delivery unconfirmed. Editing is paused. Send again to retry this request safely.':state.safe
      ?(state.reviewed?'Current slide reviewed. Use this version to update your draft.':'Slide changed. Review the current slide to use it for this draft.')
      :'Slide changed. Review and reselect objects, or recreate voice or proposal edits. Your draft is kept.';
    $('review-draft-slide').disabled=locked;
    $('use-draft-version').hidden=state.uncertain||!state.safe||!state.reviewed;
    $('use-draft-version').disabled=locked;
  }
  function updateComposer(){syncOfflineSave();const uncertain=draftUncertain();renderDraftRecovery();slideSections?.sync(pendingDeck||deck);$('version-history').disabled=!slide()||switchingDeck;const mutating=visibilityBusy||slideActions.isBusy()||!!slideSections?.isBusy()||!!slideDesignOptions?.isBusy()||!!elementAlternatives?.isBusy(),feedbackLocked=!deck||switchingDeck||feedbackSending||!commentAllowed();elementEditor.sync();$('feedback-text').disabled=feedbackLocked;$('feedback-text').readOnly=uncertain;const agentToggle=$('chat-ask-agent'),agent=ownChatAgent(),recipient=$('chat-recipient');const pressed=!!recipient.value&&recipient.value===agent?.id;agentToggle.hidden=!nativeChat||conversationChannel!=='shared'||(!agent&&!pressed);agentToggle.disabled=feedbackLocked||mutating||uncertain;$('chat-recipient-label').hidden=!nativeChat||conversationChannel!=='shared'||conversation?.access?.role!=='edit';recipient.disabled=feedbackLocked||mutating||uncertain;renderRecipient();const recipientUnavailable=!uncertain&&recipient.value&&!sharedAgents().some(agent=>agent.id===recipient.value);nativeConversation.setAgentToggle(agentToggle,pressed,agent);if(nativeChat&&commentAllowed())$('feedback-text').placeholder=conversationChannel==='private'?'Private message to your agent…':recipient.value?'Ask agent · shared with others…':'Message collaborators…';$('clear-target').disabled=feedbackSending||mutating||uncertain;$('select-parent').disabled=feedbackSending||mutating||uncertain;for(const button of $('target-members').querySelectorAll('button'))button.disabled=feedbackSending||mutating||uncertain;$('send-feedback').disabled=feedbackLocked||mutating||recipientUnavailable||recoveryState().stale||reviewingDraft||voice?.isActive()||(!$('feedback-text').value.trim()&&!chatComposer.hasFiles()&&!voiceFeedback?.segments().some(item=>item.message.trim()));chatComposer.sync({disabled:feedbackLocked||mutating||uncertain});renderAgentRecovery();$('reference-slides').disabled=feedbackLocked||mutating||uncertain;for(const id of ['project-button','new-button'])$(id).disabled=mutating;presentationActions.update(feedbackSending||switchingDeck||mutating);deckPicker?.sync();sorter?.sync();}



  /** Resolve a source relative to the canonical presentation folder. */
  function sourceURL(url){return new URL(url,location.origin+studioPath(`/decks/${deck.id}/`)).href;}
  function applyLayout(saved){for(const snapshot of [deck,pendingDeck]){if(!snapshot)continue;const lookup=new Map(snapshot.slides.map(item=>[item.id,item]));if(lookup.size===saved.slide_ids.length&&saved.slide_ids.every(id=>lookup.has(id)))snapshot.slides=saved.slide_ids.map(id=>lookup.get(id));snapshot.sections=saved.sections;snapshot.sections_hash=saved.sections_hash;}}
  let previousRatioSource;
  function setSlideRatio(snapshot){
    const canvasSource=snapshot?.id?.startsWith('pptx-')
      ? snapshot.slides.find(slide=>slide.html?.includes('data-pptx-width=')) : snapshot?.slides[0];
    const html=canvasSource?.html||'';
    if(html===previousRatioSource)return;
    previousRatioSource=html;
    const probe=document.createElement('template');probe.innerHTML=html;
    const source=probe.content.querySelector('.slide[data-pptx-width][data-pptx-height]');
    const width=Number(source?.dataset.pptxWidth),height=Number(source?.dataset.pptxHeight);
    const ratio=Number.isFinite(width)&&Number.isFinite(height)&&width>0&&height>0&&height/width>=.1&&height/width<=4?width/height:16/9;
    document.documentElement.style.setProperty('--slide-ratio',String(ratio));
  }
  /** Render approval and unread revisions independently, without reloading stable thumbnails. */
  function renderRail(snapshot=pendingDeck||deck){
    setSlideRatio(snapshot);
    void window.ArtifactRail?.show(snapshot.id);
    const approved=snapshot.slides.filter(item=>item.approved).length;
    const progress=$('progress-text'),label=`${approved} of ${snapshot.slides.length} slide${snapshot.slides.length===1?'':'s'} approved`;
    progress.innerHTML=svg('check')+`<span>${approved} / ${snapshot.slides.length}</span>`;progress.title=label;progress.setAttribute('aria-label',label);$('progress-bar').style.width=`${approved/snapshot.slides.length*100}%`;
    const signature=JSON.stringify([snapshot.id,snapshot.slides.map(item=>item.id),snapshot.sections?.map(group=>[group.id,group.slide_ids])]);
    const rebuild=signature!==railSignature;
    if(rebuild){
      railPreviews.reset();railSignature=signature;
      const entries=new Map(snapshot.slides.map((item,index)=>[item.id,`<div class="slide-entry"><button class="slide-thumb" data-id="${escape(item.id)}"><div class="thumb-preview" data-slide-id="${escape(item.id)}"></div><span class="thumb-question" hidden aria-hidden="true"></span><div class="thumb-caption"><span class="thumb-number">${String(index+1).padStart(2,'0')}</span> <span class="thumb-title">${escape(item.title)}</span><span class="dot ${item.approved?'green':'red'}" aria-hidden="true"></span></div></button>${window.FavoriteSlides.button('slide',snapshot.id,item.title,item.id,'slide-star')}<button class="slide-visibility" data-visibility-id="${escape(item.id)}" aria-label="Hide slide ${index+1}"></button></div>`]));$('slides').innerHTML=slideSections.render(snapshot,entries);
    }
    railPreviews.sync(snapshot,rebuild);
    $('slides').querySelectorAll('[data-id]').forEach((button,index)=>{
      const item=snapshot.slides[index],pendingQuestions=window.SlideQuestions.pending(item.feedback||[]).length,label=`Slide ${String(index+1).padStart(2,'0')} ${item.title}${pendingQuestions?` · ${pendingQuestions} question${pendingQuestions===1?'':'s'} awaiting your answer`:''} — ${item.approved?'Approved':'Needs review'}${item.hidden?' · Hidden from slideshow':''}${item.has_unseen_changes?' · Updated since last opened':''}`;
      const caption=button.querySelector('.thumb-title');if(caption.textContent!==item.title)caption.textContent=item.title;button.querySelector('.dot').className='dot '+(item.approved?'green':'red');
      button.setAttribute('aria-current',String(item.id===selectedId));const unread=button.querySelector('.thumb-unread')?.title;
      button.setAttribute('aria-label',unread?label+' · '+unread:label);button.title=label;button.classList.toggle('has-unseen-changes',!!item.has_unseen_changes);
      button.classList.toggle('is-hidden',!!item.hidden);
      const questionBadge=button.querySelector('.thumb-question');questionBadge.hidden=!pendingQuestions;questionBadge.innerHTML=svg('question');button.classList.toggle('has-open-question',!!pendingQuestions);
      const visibility=button.parentElement.querySelector('[data-visibility-id]');iconButton(visibility,item.hidden?'eyeOff':'eye',`${item.hidden?'Unhide':'Hide'} slide ${index+1}`);visibility.disabled=visibilityBusy||slideActions.isBusy();
    });
    slideOrder.sync();slideActions.update();sorter.sync();slideSections.sync(snapshot);slideDesignOptions?.sync(snapshot,selectedId);elementAlternatives?.sync(deck?.id===snapshot.id?deck:snapshot,selectedId);
    deckPresence.render();
  }
  function renderChangeStatus(){document.querySelector('.preview-wrap').classList.toggle('has-unseen-changes',!!(pendingDeck||deck)?.slides.find(item=>item.id===selectedId)?.has_unseen_changes);}
  /** Acknowledge only a version explicitly opened, never a background refresh. */
  async function markOpened(){
    const item=slide(),deckId=deck?.id;if(!item || (!sharedEditor && !item.has_unseen_changes))return;
    const {id,content_hash}=item;
    try{
      const result=await api(`/api/decks/${encodeURIComponent(deckId)}/slides/${encodeURIComponent(id)}/seen`,{content_hash});
      if(!result.seen||deck?.id!==deckId)return;
      for(const snapshot of [deck,pendingDeck]){const opened=snapshot?.slides.find(item=>item.id===id);if(opened?.content_hash===content_hash)opened.has_unseen_changes=false;}
      renderRail();renderChangeStatus();
    }catch(error){toast(error.message,true);}
  }
  window.addEventListener('offline',()=>{if(deck)uncertainListener(deck.id);});
  window.addEventListener('online',()=>{if(deck)void refresh();});
  const updates=window.SlideUpdates.create({refresh,workflow:refreshWorkflow,checkChat:collaborationChat?checkActiveChat:null,...(sharedEditor?{createSource:null}:{}),onError:error=>{if(sharedEditor&&error.status===404){location.replace(studioHome);return;}toast(error.message,true);}});
  function watchDeck(id){updates.watch(id);deckPresence.select(id,id?selectedId:null);if(!sharedEditor&&recentDeck!==id){recentDeck=id;void quickAccess.visit({artifact_id:id});}}
  /** Refresh time-limited agent availability without reloading slides or discussion history. */
  async function refreshWorkflow(id){
    if(deck?.id!==id||switchingDeck||isLoading||presentationActions.isBusy())return;
    if(refreshQueued){await refresh();return;}
    if(collaborationChat){await refreshConversation(id);return;}
    const snapshot=deck,baseline=deck.workflow,state=await api(`/api/decks/${encodeURIComponent(id)}/workflow`);
    if(deck!==snapshot||deck.workflow!==baseline)return;
    listenerUnverified=false;
    deck.workflow=state;if(pendingDeck?.id===id)pendingDeck.workflow=state;
    renderWorkflow();renderStart();
    if(window.StudioInvitation?.available)await refreshConversation(id);
  }
  function stepAnchor(step){return {kind:'slide',step,label:step===0?'Slide · Start':`Slide · Click ${step}`};}
  function targetLabel(target){
    return target.step!=null&&target.kind!=='slide'?`${stepAnchor(target.step).label} · ${target.label}`:target.label;
  }
  function renderTarget(){
    const designContext=feedbackDesignContext();const designChip=$('feedback-design-context');if(designChip){designChip.hidden=!designContext;designChip.textContent=designContext?(designContext.element_option_id?'Option · '+designContext.element_option_name:'Design · '+designContext.design_option_name):'';}
    const targeted=!!currentTarget,context=feedbackDraft(),targets=targetsOf(currentTarget);
    const original=deck.slides.find(item=>item.id===context?.slide_id),otherSlide=targeted&&context?.slide_id!==selectedId;
    $('target-label').textContent=targeted?`${otherSlide?'Another slide · ':''}${targetLabel(currentTarget)}${original&&context.content_hash!==original.content_hash?' · earlier version':''}`:'';
    $('target-chip').classList.toggle('has-target',targeted);$('clear-target').hidden=!targeted;
    $('target-members').hidden=targets.length<2;
    $('target-members').innerHTML=targets.length>1?targets.map((target,index)=>`<span class="target-member" title="${escape(target.quote||target.label)}"><span>${escape(target.label)}</span><button type="button" data-remove-target="${index}" aria-label="Remove ${escape(target.label)} from selection" title="Remove from selection">${svg('close')}</button></span>`).join(''):'';
    $('select-parent').hidden=!selectedElement?.parentElement||selectedElement.parentElement.matches('body,html,.slide');
    if(!collaborationChat)$('feedback-text').placeholder=targeted?'What should change here? Type @ to reference':needsBrief()?'Audience, takeaway or @reference…':'Message your agent… Type @ to reference';
  }

  /** Draw individual outlines; only a single complete anchor exposes manipulation controls. */
  function renderSelection(){
    const targets=targetsOf(currentTarget);
    selectedElement=targets.length===1&&selectedElements.length===1?selectedElements[0]:null;
    placeBox($('selection-box'),selectedElement);$('group-selection-boxes').replaceChildren();
    if(targets.length>1)for(const element of selectedElements){const box=document.createElement('div');box.className='element-box selected';$('group-selection-boxes').append(box);placeBox(box,element);}
  }

  /** Resolve anchors only in the exact slide version they describe. */
  function restoreSelection(context=feedbackDraft()){
    const doc=$('preview').contentDocument;
    selectedElements=[];
    if(context?.slide_id===selectedId&&context.content_hash===slide()?.content_hash&&doc?.body?.dataset.previewKey===context.content_hash){
      for(const target of targetsOf(currentTarget)){try{const element=doc?.querySelector(target.selector);if(element)selectedElements.push(element);}catch{}}
    }
    renderSelection();elementEditor.select(selectedElement);objectPicker.sync(selectedElements);
  }

  /** Place a highlight in slide-relative coordinates so it survives viewport resizing. */
  function placeBox(box,element){if(!element){box.hidden=true;return;}const rect=element.getBoundingClientRect(),frame=$('preview').contentDocument.documentElement;const width=frame.clientWidth,height=frame.clientHeight;box.hidden=false;box.style.left=`${rect.left/width*100}%`;box.style.top=`${rect.top/height*100}%`;box.style.width=`${rect.width/width*100}%`;box.style.height=`${rect.height/height*100}%`;}
  /** Use a stable element ID when present, with a structural selector as a fallback. */
  function selectorFor(element){if(element.id)return `#${CSS.escape(element.id)}`;if(element.dataset.elementId)return `[data-element-id="${CSS.escape(element.dataset.elementId)}"]`;const parts=[];let node=element;while(node&&node.tagName.toLowerCase()!=='body'){const tag=node.tagName.toLowerCase();const siblings=[...(node.parentElement?.children||[])].filter(sibling=>sibling.tagName===node.tagName);parts.unshift(`${tag}:nth-of-type(${siblings.indexOf(node)+1})`);node=node.parentElement;}return parts.join(' > ');}
  /** Give the highlighted item a short human-readable name. */
  function labelFor(element){const tag=element.tagName.toLowerCase();const types={h1:'Heading',h2:'Heading',h3:'Heading',p:'Text',span:'Text',img:'Image',svg:'Diagram',rect:'Box',circle:'Circle',path:'Shape',line:'Line',text:'Chart label',div:'Group',g:'Group'};const name=element.getAttribute('aria-label')||element.getAttribute('alt')||(element.innerText||element.textContent).trim().replace(/\s+/g,' ');return `${types[tag]||'Element'}${name?` · ${name.slice(0,95)}`:''}`.slice(0,200);}
  /** Remove editor-only focus attributes from the immutable source snapshot. */
  function elementSnapshot(element){const clone=element.cloneNode(true);for(const node of [clone,...clone.querySelectorAll('[data-review-focus]')]){if(node.hasAttribute('data-review-focus')){node.removeAttribute('data-review-focus');node.removeAttribute('tabindex');}}return clone.outerHTML.slice(0,15000);}
  /** Make major slide elements selectable without a pointing device. */
  function bindKeyboardSelection(doc,bindEvents=true){
    for(const element of doc.querySelectorAll('h1,h2,h3,h4,h5,h6,p,img,svg,[data-element-id]')){if(element.hasAttribute('tabindex')||element.closest('svg')!==null&&element.tagName.toLowerCase()!=='svg')continue;element.tabIndex=0;element.dataset.reviewFocus='';}
    if(!bindEvents)return;
    for(const type of ['pointerdown','pointermove','click','dblclick','wheel'])doc.addEventListener(type,event=>{if(document.body.classList.contains('workspace-clean-view'))event.stopImmediatePropagation();},true);
    doc.addEventListener('keydown',event=>{if(document.body.classList.contains('workspace-clean-view') && event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();workspacePanels.exitView();}},true);
    if(bindEvents){
      doc.addEventListener('keydown',elementKey,true);workspaceMenu?.bindDocument(doc);
      doc.addEventListener('pointerdown',()=>{elementMenu.close();canvasMenu.close();if($('slide-menu').matches(':popover-open'))slideMenu.close();},true);
      doc.addEventListener('contextmenu',async event=>{
        if(document.body.classList.contains('workspace-clean-view')||window.ElementCommands.typing(event.target)||feedbackSending||elementEditor.isBusy())return;
        const target=event.target.closest('svg')?.classList.contains('icon')?event.target.closest('svg'):event.target;
        const point=window.ElementCommands.framePoint($('preview'),event.clientX,event.clientY,{width:doc.documentElement.clientWidth,height:doc.documentElement.clientHeight});
        if(target.matches('html,body,.slide')){event.preventDefault();if(point)showCanvasMenu(point);return;}
        event.preventDefault();
        if(!selectedElements.some(element=>element===target||element.contains(target))&&!await selectElement(target,false))return;
        if(point)showElementMenu(point);
      });
    }
    doc.addEventListener('keydown',async event=>{if(!['Enter',' '].includes(event.key)||event.defaultPrevented||event.altKey||elementEditor.isEditing()||elementEditor.isBusy()||feedbackSending)return;const element=event.target.closest('[data-review-focus]');if(!element)return;event.preventDefault();await selectElement(element,false,isAdditive(event));if(selectedElement){if($('edit-element-text').disabled)$('element-properties').querySelector('[data-panel=objects]')?.focus();else properties.focusText();}});
  }
  function elementCommand(command){
    if(!selectedElements.length||feedbackSending||elementEditor.isBusy()||groupEditor?.state().busy)return false;
    if(selectedElements.length>1||groupEditor?.state().dirty||groupEditor?.state().canRedo||groupEditor?.state().sent){if(command==='delete'){void previewSelection('delete');return true;}if(command==='undo'||command==='redo'){groupEditor[command]();return true;}if(command==='send'){void groupEditor.send();return true;}if(command==='cancel'){if(groupEditor.state().dirty||groupEditor.state().canRedo||groupEditor.state().sent){groupEditor.cancel();$('preview').focus({preventScroll:true});}else void selectElement(null,false);return true;}return false;}
    if(typeof command==='object'){elementEditor.nudge(command.key,command.step);return true;}
    if(command==='undo'||command==='redo'){elementEditor[command]();return true;}
    if(command==='delete'){elementEditor.delete();return true;}
    if(command==='edit'){properties.focusText();return true;}
    if(command==='send'){void elementEditor.commit();return true;}
    if(command==='cancel'){if(elementEditor.isEditing())elementEditor.cancel();else void selectElement(null,false);return true;}
    return false;
  }
  async function finishEdits(){
    if(groupEditor&&!groupEditor.finish()){toast('Send or cancel the selection edit first.',true);groupEditor.toolbar.querySelector('button')?.focus();return false;}
    if(!await elementEditor.finish())return false;
    groupEditor?.onSelectionChange();return true;
  }
  function groupContext(){
    const roots=selectedElements.filter(element=>!selectedElements.some(other=>other!==element&&other.contains(element)));
    const targets=targetsOf(currentTarget).filter(target=>roots.some(element=>element.matches(target.selector)));
    if(!targets.length)return null;
    return {deck_id:deck.id,slide_id:selectedId,content_hash:slide().content_hash,target:groupTargets(targets),request_id:crypto.randomUUID()};
  }
  groupEditor=window.MultiElementEdits.create({doc:document,getElements:()=>selectedElements,getContext:groupContext,onError:message=>toast(message,true),onChange:state=>{$('element-properties').inert=state.dirty||state.canRedo||state.sent;$('element-tools').inert=state.dirty||state.canRedo||state.sent;queueMicrotask(resumePreviewUpdates);},onSend:async({context,message})=>{
    if(!deck||context.deck_id!==deck.id||context.slide_id!==selectedId||context.content_hash!==slide().content_hash)throw Error('The slide changed. Reselect the objects before sending.');
    await postFeedback(`/api/decks/${encodeURIComponent(context.deck_id)}/slides/${encodeURIComponent(context.slide_id)}/feedback`,{message,target:context.target,content_hash:context.content_hash,request_id:context.request_id});await refresh();toast('Sent to agent.');
  }});
  groupEditor.toolbar.addEventListener('click',()=>{if(groupEditor.toolbar.hidden)$('preview').focus({preventScroll:true});});
  async function previewSelection(action){if(feedbackSending)return;if(voice.isActive()){toast('Stop dictation before editing the selection.');return;}if(!await elementEditor.finish())return;groupEditor.preview(action);}
  async function saveSelectionImage(original=false){
    const deckId=deck?.id,id=selectedId,item=slide(),doc=$('preview').contentDocument;
    const context=feedbackDraft(),selectors=targetsOf(currentTarget).map(target=>target.selector);
    if(!selectors.length||context?.slide_id!==id||context.content_hash!==item?.content_hash||doc?.body?.dataset.previewKey!==item.content_hash)throw Error('Select objects on the displayed slide first.');
    toast('Preparing image…');
    const preview=await window.ImageExport.snapshot(doc,{slide:true,selectors});
    await window.ImageExport.save(`/api/decks/${encodeURIComponent(deckId)}/slides/${encodeURIComponent(id)}/selection-image`,{content_hash:item.content_hash,...preview,transparent:true,format:original?'original':'png'});
    toast('Image downloaded.');
  }
  function showElementMenu(point){
    if(!deck||!selectedElements.length||feedbackSending||elementEditor.isBusy()||groupEditor.state().busy)return;
    const context=[deck.id,selectedId,slide().content_hash,currentTarget],single=!!selectedElement,primary=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘':'Ctrl+';
    const run=command=>()=>{if(!deck||JSON.stringify(context)!==JSON.stringify([deck.id,selectedId,slide().content_hash,currentTarget]))return;elementCommand(command);};
    const entry=(label,glyph,execute,extra={})=>({label,icon:svg(glyph),run:execute,...extra});
    const pending=groupEditor.state(),guard=action=>()=>{if(JSON.stringify(context)===JSON.stringify([deck?.id,selectedId,slide()?.content_hash,currentTarget]))void previewSelection(action);};
    elementMenu.panel.setAttribute('aria-label',single?'Object actions':'Selected objects');
    elementMenu.show({...point,focus:$('preview'),commands:[
      entry('Undo','restore',pending.canUndo?()=>groupEditor.undo():run('undo'),{keys:primary+'Z',disabled:!pending.canUndo&&(!single||!elementEditor.canUndo())}),
      entry('Redo','refresh',pending.canRedo?()=>groupEditor.redo():run('redo'),{keys:primary+'Shift+Z',disabled:!pending.canRedo&&(!single||!elementEditor.canRedo())}),
      {separator:true},...(single?[entry('Edit text','edit',run('edit'),{keys:'F2',disabled:!elementEditor.canEdit()||pending.dirty||pending.sent}),entry('Format object…','palette',()=>{$('element-properties').querySelector('input:not(:disabled),textarea:not(:disabled),button:not(:disabled)')?.focus();},{disabled:pending.dirty||pending.sent})]:[]),
      entry(single?'Delete object':'Delete selection','trash',single?run('delete'):guard('delete'),{keys:'Delete',danger:true,disabled:pending.sent}),
      {separator:true},entry('Save as image…','download',()=>saveSelectionImage()),
      ...(single&&selectedElement.localName==='img'?[entry('Save original image…','image',()=>saveSelectionImage(true))]:[]),
      {separator:true},entry('Arrange…','batch',()=>showArrangeMenu(point,context),{disabled:pending.sent}),
      entry(single?'Align to slide…':'Ask agent to align…','align',()=>showAlignContext(point,context),{disabled:pending.sent}),
      {separator:true},entry('Comment on selection','chat',()=>{$('feedback-text').focus();}),
      entry('Send edit','send',pending.dirty?()=>groupEditor.send():run('send'),{keys:primary+'Enter',disabled:!pending.dirty&&(!single||!elementEditor.isEditing())}),
      entry(pending.sent?'Dismiss preview':'Cancel edit','close',pending.dirty||pending.sent?()=>groupEditor.cancel():run('cancel'),{keys:'Esc',disabled:!pending.dirty&&!pending.sent&&(!single||!elementEditor.isEditing())}),
      entry('Clear selection','cursor',()=>void selectElement(null,false),{disabled:pending.dirty||elementEditor.isEditing()})
    ]});
  }
  function showArrangeMenu(point,context){
    if(JSON.stringify(context)!==JSON.stringify([deck?.id,selectedId,slide()?.content_hash,currentTarget]))return;
    elementMenu.show({...point,focus:$('preview'),commands:[
      {label:'Back',icon:svg('left'),run:()=>showElementMenu(point)},{separator:true},
      ...[['front','Bring to front','first'],['forward','Bring forward','up'],['backward','Send backward','down'],['back','Send to back','last']].map(([action,label,glyph])=>({label,icon:svg(glyph),run:()=>void previewSelection(action)}))
    ]});
  }
  function showAlignContext(point,context){
    if(JSON.stringify(context)!==JSON.stringify([deck?.id,selectedId,slide()?.content_hash,currentTarget]))return;
    const single=!!selectedElement;
    elementMenu.show({...point,focus:$('preview'),commands:[{label:'Back',icon:svg('left'),run:()=>showElementMenu(point)},{separator:true},
      ...[['left','Align left'],['center','Center horizontally'],['right','Align right'],['top','Align top'],['middle','Center vertically'],['bottom','Align bottom']].map(([action,label])=>({label,icon:svg('align'),run:()=>{if(single){$('element-align-menu').querySelector(`[data-align="${action}"]`)?.click();}else void previewSelection(action);}}))
    ]});
  }
  function elementKey(event){
    if(!selectedElements.length||document.querySelector('dialog[open]')||elementMenu.isOpen())return;
    const previewDoc=$('preview').contentDocument,inPreview=event.target.ownerDocument===previewDoc;
    if(inPreview){if(event.target!==previewDoc.body&&!selectedElements.some(element=>element.contains(event.target)))return;}
    else if(!event.target.closest('#preview-wrap,#element-properties,#element-tools,.multi-element-tools'))return;
    const command=window.ElementCommands.shortcut(event);if(!command)return;if(typeof command==='object'&&selectedElements.length>1){event.preventDefault();return;}
    event.preventDefault();event.stopPropagation();
    if(command==='menu'){const rect=window.ElementProperties.frameAnchor(selectedElements[0].getBoundingClientRect(),$('preview'));showElementMenu({x:rect.left,y:rect.top+rect.height});}
    else elementCommand(command);
  }
  document.addEventListener('keydown',elementKey,true);
  document.addEventListener('contextmenu',event=>{if(!selectedElements.length||window.ElementCommands.typing(event.target)||!event.target.closest('#element-properties,#selection-box'))return;event.preventDefault();showElementMenu({x:event.clientX,y:event.clientY});});
  /** Store a selection without silently moving an existing draft to another revision. */
  function setTarget(target,{retarget=false,focus=false}={}){
    if(draftUncertain())return;
    const step=animationPreview.currentStep();
    if(step!==null&&target?.step==null&&!liveProposalContext())target=target?{...target,step}:stepAnchor(step);
    elementMenu.close();elementEditor.select(null);currentTarget=target;hoverElement=null;$('hover-box').hidden=true;
    const previous=feedbackDraft()||{};
    feedbackDrafts.set(chatKey(),{...previous,target,request_id:crypto.randomUUID(),...(retarget||!previous.content_hash?{slide_id:selectedId,context_slide_id:selectedId,content_hash:slide().content_hash,design_option_id:undefined,design_option_name:undefined,element_option_id:undefined,element_option_name:undefined,element_context_hash:undefined}:{})});
    if(retarget)draftRecovery.delete(chatKey());
    retainDraft();voice?.boundary($('feedback-text'));restoreSelection();renderTarget();updateComposer();if(focus)$('feedback-text').focus();
  }
  function targetFor(element){
    const rect=element.getBoundingClientRect(),canvas=$('preview').contentDocument.querySelector('.slide').getBoundingClientRect(),clamp=value=>Math.max(0,Math.min(1,value));
    return {selector:selectorFor(element),label:labelFor(element),quote:(element.innerText||element.textContent).trim().slice(0,2000),html:elementSnapshot(element),x:clamp((rect.left-canvas.left)/canvas.width),y:clamp((rect.top-canvas.top)/canvas.height),width:clamp(rect.width/canvas.width),height:clamp(rect.height/canvas.height)};
  }
  async function finishAlternativesForSelection(elements){
    const frame=$('preview'),source=frame.contentDocument,deckId=deck?.id,slideId=selectedId;
    if(elements.some(element=>!element.isConnected||element.ownerDocument!==source)||source?.body?.dataset.previewKey!==slide()?.content_hash)return null;
    const selectors=elements.map(selectorFor);
    if(elementAlternatives&&!await elementAlternatives.finish())return null;
    const hash=slide()?.content_hash;
    if(deck?.id!==deckId||selectedId!==slideId||!hash)return null;
    const doc=await waitForSlidePreview(deckId,slideId,hash);
    if(!doc)return null;
    try{const mapped=selectors.map(selector=>doc.querySelector(selector));return mapped.every(Boolean)?mapped:null;}catch{return null;}
  }
  async function waitForSlidePreview(deckId,slideId,hash){
    const ready=()=>$('preview').dataset.loadToken?.endsWith('-ready')&&$('preview').contentDocument?.body?.dataset.previewKey===hash;
    const previewWrap=$('preview-wrap');
    if(!ready())await new Promise(resolve=>{
      let timer;const done=()=>{clearTimeout(timer);previewWrap.removeEventListener('selection-preview-ready',done);resolve();};
      previewWrap.addEventListener('selection-preview-ready',done,{once:true});timer=setTimeout(done,11000);
      if(ready())done();
    });
    if(deck?.id!==deckId||selectedId!==slideId||slide()?.content_hash!==hash||!ready())return null;
    return $('preview').contentDocument;
  }
  async function selectElements(elements,additive=false){
    if(draftUncertain()||feedbackSending||elementEditor.isBusy()||!await finishEdits())return false;
    elements=await finishAlternativesForSelection(elements);if(!elements)return false;
    const doc=$('preview').contentDocument,context=feedbackDraft();
    if(doc?.body?.dataset.previewKey!==slide()?.content_hash||elements.some(element=>!element.isConnected||element.ownerDocument!==doc))return false;
    if(additive&&currentTarget&&(context?.slide_id!==selectedId||context.content_hash!==slide().content_hash)){toast('Start a new selection on this version first.');return false;}
    const targets=new Map((additive?targetsOf(currentTarget):[]).map(target=>[target.selector,target]));
    for(const element of elements){const target=targetFor(element);targets.set(target.selector,target);}
    setTarget(groupTargets([...targets.values()].slice(0,100)),{retarget:true,focus:false});return true;
  }
  /** Capture original geometry and toggle context without treating a group as an editable object. */
  async function selectElement(element,focus=true,additive=false){
    if(draftUncertain()||elementEditor.isBusy()||feedbackSending||!await finishEdits())return false;
    if(element&&(!element.isConnected||element.ownerDocument!==$('preview').contentDocument||element.ownerDocument.body?.dataset.previewKey!==slide()?.content_hash))return false;
    if(element&&!additive&&elementAlternatives?.selection(element))return true;
    if(element){const mapped=await finishAlternativesForSelection([element]);if(!mapped)return false;element=mapped[0];}
    else if(elementAlternatives&&!await elementAlternatives.finish())return false;
    if(element&&!element.isConnected)return false;
    const context=feedbackDraft();
    if(element&&element===selectedElement&&!additive&&context?.content_hash===slide().content_hash&&context?.slide_id===selectedId&&!draftRecovery.get(chatKey())?.conflict){if(focus)$('feedback-text').focus();return true;}
    if(additive&&currentTarget&&(context?.slide_id!==selectedId||context.content_hash!==slide().content_hash)){toast('These objects belong to an earlier version. Click without a modifier to start a new selection.');return false;}
    if(!element||element.matches('body,html,.slide')){if(!additive)setTarget(null,{focus});return true;}
    elementEditor.select(null);
    const target=targetFor(element);
    setTarget(groupTargets(selectTargets(targetsOf(currentTarget),target,additive)),{retarget:true,focus});return true;
  }
  /** Install immediate hover and click targeting inside the script-free slide preview. */
  function bindPreview(){
    if(sharedEditor&&!canEditShared())return;
    groupEditor?.onSelectionChange();const doc=$('preview').contentDocument;if(!doc)return;
    elementAlternatives?.bindPreview(doc);elementEditor.bind(doc);const fresh=!boundPreviewDocuments.has(doc);
    if(fresh){
      previewMarquee?.destroy();
      previewMarquee=window.MarqueeSelection.create({doc,candidates:()=>window.SlideObjects.collect(doc).map(item=>item.element),
        enabled:()=>!document.body.classList.contains('workspace-clean-view')&&!elementEditor.isEditing()&&!elementEditor.isBusy()&&!feedbackSending&&!elementAlternatives?.isOpen()&&!groupEditor.state().dirty&&!groupEditor.state().canRedo,
        onSelect:selectElements,onActivity:active=>{if(active){hoverElement=null;$('hover-box').hidden=true;}else requestAnimationFrame(resumePreviewUpdates);},onError:message=>toast(message,true)});
    }
    bindKeyboardSelection(doc,fresh);doc.documentElement.style.cursor='crosshair';
    if(fresh){
      boundPreviewDocuments.add(doc);
      doc.addEventListener('wheel',event=>sorter.zoomWheel(event,$('preview')),{passive:false});
      doc.addEventListener('pointermove',event=>{
        if(elementEditor.isEditing()||elementEditor.isBusy()||elementAlternatives?.isOpen()||previewMarquee.active())return;
        let target=event.target;if(!(target instanceof doc.defaultView.Element)||target.matches('html,body,.slide')){hoverElement=null;$('hover-box').hidden=true;return;}
        if(target.closest('svg')?.classList.contains('icon'))target=target.closest('svg');
        if(selectedElements.includes(target)){$('hover-box').hidden=true;return;}
        if(hoverElement===target)return;hoverElement=target;placeBox($('hover-box'),target);$('hover-box').querySelector('span').textContent=labelFor(target);
      });
      doc.documentElement.addEventListener('pointerleave',()=>{$('hover-box').hidden=true;hoverElement=null;});
      doc.addEventListener('click',event=>{
        if(event.defaultPrevented||elementEditor.isEditing()||elementEditor.isBusy()||feedbackSending)return;
        event.preventDefault();event.stopPropagation();if(elementEditor.consumeClick())return;
        let target=event.target;if(target.closest('svg')?.classList.contains('icon'))target=target.closest('svg');
        void selectElement(target,false,isAdditive(event));
      });
    }
    restoreSelection();renderTarget();
  }
  /** Render discussion as text, including element anchors and original-version labels. */
  function renderWorkflow(){
    const state=collaborationChat?conversationWorkflow():deck.workflow||{pending:0};
    $('chat-tabs').hidden=!collaborationChat;
    const legacyPending=collaborationChat&&conversationChannel==='private'?(legacyWorkflow?.pending||0):0;
    const delivery=$('send-batch').closest('.delivery-panel');
    if((document.activeElement===$('send-batch')&&(!state.pending||!commentAllowed()))||
       (document.activeElement===$('send-legacy-batch')&&!legacyPending))$('copy-conversation').focus({preventScroll:true});
    delivery.hidden=!state.pending&&!legacyPending;
    $('send-batch').hidden=!state.pending;
    $('send-batch').disabled=!commentAllowed();
    $('send-legacy-batch').hidden=!legacyPending;
    if(state.pending)iconButton($('send-batch'),'send','Send saved messages for this presentation ('+state.pending+')',true);
    if(legacyPending)iconButton($('send-legacy-batch'),'send','Send earlier saved messages for this presentation ('+legacyPending+')',true);
    if(collaborationChat){
      $('feedback-text').placeholder=commentAllowed()?(conversationChannel==='private'?'Private message to your agent…':$('chat-ask-agent').getAttribute('aria-pressed')==='true'?'Ask agent · shared with others…':'Message collaborators…'):'View access';
      renderChatTabs();
    }
    $('end-review').hidden=!state.review_connected;
    showListener();
    iconButton($('send-feedback'),'up','Send feedback',false);$('send-feedback').innerHTML=upwardArrow;$('send-feedback').title+=' (Enter · Shift+Enter for a new line)';
    slideQuestions.updateDelivery($('feedback-list'));
  }

  /** Keep each preview tied to its exact content snapshot while an agent revises the file. */
  function previewDocument(item,deckId,designHash=deck?.design_hash||item.content_hash,attempt=0){const origin=location.origin,files=origin+studioPath('/decks/'+deckId+'/');return '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src '+origin+' \'unsafe-inline\'; img-src '+origin+' data:; font-src '+origin+' data:; script-src \'none\'; base-uri '+origin+';"><base href="'+files+'"><link rel="stylesheet" href="'+files+'theme.css?v='+designHash+'&retry='+attempt+'"><link rel="stylesheet" href="'+origin+'/runtime/slideshow.css"><style>html,body{width:100%;height:100%;overflow:hidden}article.slide[data-pptx-width][data-pptx-height]{width:100%;height:100%}.slide,.slide *,.slide::before,.slide::after,.slide *::before,.slide *::after{animation-play-state:paused!important}[data-review-focus]:focus-visible{outline:2px solid #386df0;outline-offset:3px}</style></head><body data-preview-key="'+item.content_hash+'">'+item.html+'</body></html>';}
  const previewLoader=window.SlidePreviewLoader.create({
    documentFor:previewDocument,
    onStart:(frame,reused)=>{
      const main=frame.id==='preview';
      if(main){
        clearTimeout(previewStatusTimer);$('preview-status').hidden=true;
        $('objects-button').disabled=true;$('approve-button').disabled=true;$('retry-preview').hidden=true;
        previewStatusTimer=setTimeout(()=>{$('preview-message').textContent=reused?'Loading slide…':'Loading design…';$('preview-status').hidden=false;},180);
      }else frame.parentElement.dataset.previewStatus='';
    },
    onReady:(frame,doc)=>{
      window.SlideAnimationPreview.freeze(doc);delete frame.parentElement.dataset.previewStatus;
      if(frame.id==='preview'){clearTimeout(previewStatusTimer);$('preview-status').hidden=true;bindPreview();objectPicker.refresh();objectPicker.sync(selectedElements);animationPreview.bind();$('approve-button').disabled=false;frame.dispatchEvent(new Event('selection-preview-ready'));}
    },
    onFailure:frame=>{
      frame.parentElement.dataset.previewStatus='Design unavailable';
      if(frame.id==='preview'){clearTimeout(previewStatusTimer);$('preview-status').hidden=false;$('preview-message').textContent='Slide couldn’t load.';$('retry-preview').hidden=false;$('preview-wrap').dispatchEvent(new Event('selection-preview-ready'));}
    }
  });
  /** Keep the current document and loaded fonts when only slide content changes. */
  let pendingMainPreview=null;
  function cancelMainPreview(){
    if(!pendingMainPreview)return;
    pendingMainPreview.cancelPreview();pendingMainPreview.remove();pendingMainPreview=null;
  }
  function loadPreview(frame,item,deckId,designHash=deck?.design_hash||item.content_hash){
    if(frame.id!=='preview'){previewLoader.load(frame,item,deckId,designHash||item.content_hash);return;}
    const version=`${deckId}/${item.id}/${item.content_hash}/${designHash||item.content_hash}`;
    if(pendingMainPreview?.dataset.pendingVersion===version)return;
    if(frame.dataset.loadToken===version+'-ready'){
      cancelMainPreview();clearTimeout(previewStatusTimer);$('preview-status').hidden=true;frame.inert=false;frame.removeAttribute('aria-hidden');bindPreview();objectPicker.refresh();animationPreview.bind();$('approve-button').disabled=false;return;
    }
    cancelMainPreview();animationPreview.reset();
    const staging=frame.cloneNode(false);staging.removeAttribute('id');staging.removeAttribute('srcdoc');staging.dataset.pendingVersion=version;
    staging.style.cssText='position:absolute;inset:0;visibility:hidden;pointer-events:none';staging.inert=true;staging.setAttribute('aria-hidden','true');
    frame.inert=true;frame.setAttribute('aria-hidden','true');frame.parentElement.append(staging);pendingMainPreview=staging;
    clearTimeout(previewStatusTimer);$('preview-status').hidden=true;$('objects-button').disabled=true;$('approve-button').disabled=true;$('retry-preview').hidden=true;
    previewStatusTimer=setTimeout(()=>{$('preview-message').textContent=frame.dataset.loadToken?.endsWith('-ready')?'Loading slide… Showing the earlier preview.':'Loading slide…';$('preview-status').hidden=false;},180);
    const loader=window.SlidePreviewLoader.create({documentFor:previewDocument,
      onReady:(candidate,doc)=>{
        if(pendingMainPreview!==candidate)return;
        frame.removeAttribute('id');candidate.id='preview';candidate.style.cssText='';candidate.inert=false;candidate.removeAttribute('aria-hidden');delete candidate.dataset.pendingVersion;pendingMainPreview=null;frame.remove();
        animationPreview.setFrame(candidate);objectPicker.setFrame(candidate);elementAlternatives?.setFrame(candidate);
        clearTimeout(previewStatusTimer);$('preview-status').hidden=true;window.SlideAnimationPreview.freeze(doc);bindPreview();objectPicker.refresh();objectPicker.sync(selectedElements);animationPreview.bind();$('approve-button').disabled=false;$('preview-wrap').dispatchEvent(new Event('selection-preview-ready'));
      },
      onFailure:candidate=>{if(pendingMainPreview!==candidate)return;pendingMainPreview=null;candidate.remove();clearTimeout(previewStatusTimer);$('preview-status').hidden=false;$('preview-message').textContent=frame.dataset.loadToken?.endsWith('-ready')?'Slide couldn’t load. Showing the earlier preview.':'Slide couldn’t load.';$('retry-preview').hidden=false;$('preview-wrap').dispatchEvent(new Event('selection-preview-ready'));}
    });
    // Keep the loader with its candidate so cancellation also stops its retries.
    staging.cancelPreview=()=>loader.cancel(staging);loader.load(staging,item,deckId,designHash||item.content_hash);
  }
  const railPreviews=window.SlideRailPreviews.create({rail:$('slides'),load:loadPreview,cancel:frame=>previewLoader.cancel(frame)});
  /** Offer one concrete handoff when the first draft still needs an agent. */
  function renderStart(){
    const fresh=starting(),noBrief=needsBrief();
    $('start-help').hidden=!fresh||deck.workflow?.agent_waiting||[...(deck.feedback||[]),...(slide()?.feedback||[])].some(item=>item.author==='agent');
    $('start-help-text').textContent=noBrief?'Add a brief below.':'Ask your agent to draft the slides.';
    if(noBrief){$('agent-summary').hidden=true;$('agent-panel').hidden=!slide().agent.alternatives.length&&!deck.brief_files?.length;}
    else if(fresh&&slide().agent.summary==='Template draft. Replace with your presentation content.')$('agent-summary').textContent='Brief saved.';
  }

  /** Keep questions visible and supporting explanations behind one disclosure. */
  function renderAgentContext(item){
    const context=item.agent;
    $('agent-panel').hidden=!context.summary&&!context.alternatives.length&&!context.questions.length&&!deck.brief_files?.length;$('brief-attachments').innerHTML=(deck.brief_files||[]).map((file,index)=>`<a class="file-chip" href="${escape(studioPath(`/api/decks/${deck.id}/brief-files/${index}`))}" download>${svg('attach')}${escape(file.name)}</a>`).join('');
    $('questions').hidden=!context.questions.length;
    $('agent-summary').textContent=context.summary;
    $('agent-summary').hidden=!context.summary;
    $('questions').innerHTML=context.questions.map(question=>`<p class="question">${escape(question)}</p>`).join('');
    $('alternatives-panel').hidden=!context.alternatives.length;
    $('alternative-count').textContent=context.alternatives.length?`(${context.alternatives.length})`:'';
    $('alternatives').innerHTML=context.alternatives.map(value=>`<p class="alternative">${escape(value)}</p>`).join('');
    if(agentNotesKey!==key()){$('agent-panel').open=false;agentNotesKey=key();}
  }
  /** Identify chat senders visually and retain their names for assistive technology. */
  function chatAvatar(author,isReply=false,name=''){
    const user=author==='user',label=escape(name||((user?'You':'Agent')+(isReply?' reply':'')));
    return `<span class="chat-sender"><span class="chat-avatar ${user?'user':'agent'}" role="img" aria-label="${label}" title="${label}">${svg(user?'user':'robot')}</span>${name&&name!=='You'?`<span class="chat-sender-name" title="${label}">${label}</span>`:''}${isReply?`<span class="chat-reply" aria-hidden="true" title="Reply">${svg('reply')}</span>`:''}</span>`;
  }
  function threadReplyOptions(item) {
    const id=deck.id,slideId=item.id,channel=conversationChannel;
    const selected=()=>deck?.id===id&&selectedId===slideId&&conversationChannel===channel;
    const current=()=>selected()&&!switchingDeck;
    const source=parent=>conversation?.messages.find(message=>message.id===-parent.event_id);
    const route=parent=>nativeConversation.replyRecipient(source(parent),conversation,channel);
    const canReply=parent=>selected()&&commentAllowed()&&parent.released!==false&&!parent.question&&
      (parent.scoped?Boolean(source(parent)&&route(parent).allowed):!sharedEditor);
    return {
      canReply,
      replyHint:parent=>parent.scoped?route(parent).hint:'Reply to your agent',
      onReply:async(parent,message,requestId)=>{
        if(!current()||!canReply(parent))throw new Error('This thread is no longer available for replies.');
        if(parent.scoped){
          const sent=await scopedChat.reply(id,{message,requestId,replyTo:-parent.event_id,channel,...route(parent)});
          if(current()&&conversationDeck===id&&conversation){
            conversationRead++;
            if(!conversation.messages.some(value=>value.id===sent.id))conversation.messages.push(sent);
            conversation.messages.sort((a,b)=>a.cursor-b.cursor);
            commentsSignature='';renderComments(slide());
          }
        }else{
          const presentation=parent.scope==='presentation';
          const endpoint=presentation?`/api/decks/${encodeURIComponent(id)}/feedback`:
            `/api/decks/${encodeURIComponent(id)}/slides/${encodeURIComponent(parent.slide_id||slideId)}/feedback`;
          const body={message,request_id:requestId,reply_to:parent.event_id,expected_mode:'live',
            ...(presentation?{context_slide_id:parent.context_slide_id||null}:{
              content_hash:parent.content_hash??'',target:parent.target||null,
              ...(parent.design_option_id?{design_option_id:parent.design_option_id}:{}),
              ...(parent.element_option_id?{element_option_id:parent.element_option_id,element_context_hash:parent.element_context_hash}:{}),
            })};
          await ensureLive(id);
          if(!current())throw new Error('The conversation changed. Your thread draft was kept.');
          await api(endpoint,body);
          if(current())await refresh();
        }
      },
    };
  }
  /** Preserve reading position while new messages arrive. */
  function renderComments(item){
    if(!item)return;
    const comments=currentComments(item);
    $('feedback-count').textContent=comments.length?String(comments.length):'';
    const context=`${studioHome}:${conversation?.person||'local'}:${key()}:${conversationChannel}`;
    const signature=JSON.stringify([item.content_hash,comments,conversation?.access,conversation?.agents,commentAllowed()]),list=$('feedback-list'),changedContext=commentsKey!==context;
    if(!changedContext&&signature===commentsSignature)return;
    if(!changedContext&&chatThreads.isComposing(list))return;
    const pendingQuestions=window.SlideQuestions.pending(comments).length,questionStatus=$('chat-question-status');questionStatus.hidden=!pendingQuestions;iconButton(questionStatus,'question',`${pendingQuestions} question${pendingQuestions===1?'':'s'} awaiting your answer`,false);
    const focused=slideQuestions.captureFocus(list),threadFocus=chatThreads.capture(list);
    const atEnd=list.scrollHeight-list.scrollTop-list.clientHeight<35;
    commentsKey=context;commentsSignature=signature;
    list.innerHTML=window.StudioChatTimeline.render(comments,comment=>comment.created_at,comment=>comment.question&&comment.author==='agent'?slideQuestions.render(comment,comments,deck.id,item.id,item.content_hash):`<article class="comment ${comment.author}${comment.mentioned?' mentioned':''}${comment.agentRequest?' is-agent-request':''}" data-comment-id="${comment.event_id}"${comment.collaborator?' data-collaborator':''}><div class="comment-header">${chatAvatar(comment.author,!!comment.reply_to,comment.name)}${comment.agentRequest?nativeConversation.agentBadge(comment.agentRecipient,escape):''}${comment.scoped&&!nativeChat?'<small class="shared-message-label">Shared</small>':''}<time>${escape(new Date(comment.created_at).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}))}</time></div>${comment.target?`<button type="button" class="comment-target" data-event="${comment.event_id}" title="${escape(comment.target.quote||'')}">↖ ${escape(targetLabel(comment.target))}</button>`:''}<div class="chat-markdown">${window.SlideChatMarkdown.render(comment.author==='user'&&comment.target?(window.MultiElementEdits.readableMessage(comment.message)||comment.message):comment.message)}${comment.edit_summary?.length?`<p class="chat-edit-summary">${escape(comment.edit_summary.join('\n'))}</p>`:window.ElementProperties.summary(comment.edit_intent).map(value=>`<span class="element-edit-summary">${escape(value)}</span>`).join('')}${comment.original_request?`<details class="chat-edit-details"><summary>Exact request</summary><pre>${escape(comment.original_request)}</pre></details>`:''}</div>${slideDesignOptions?.card(comment)||''}${elementAlternatives?.card(comment)||''}${comment.element_option_id?`<span class="comment-design-context">Option · ${escape(comment.element_option_name||'Saved alternative')}</span>`:''}${comment.design_option_id?`<span class="comment-design-context">Design · ${escape(comment.design_option_name||'Saved alternative')}</span>`:''}${chatComposer.sentFiles(comment)}${!comment.released?'<span class="comment-pending">Not sent</span>':''}${comment.scope!=='presentation'&&!comment.design_option_id&&!comment.design_set_id&&!comment.element_option_id&&!comment.element_set_id&&((comment.scoped&&comment.target&&!comment.content_hash)||(comment.content_hash&&comment.content_hash!==item.content_hash))?`<span class="old-version">${comment.scoped&&comment.target&&!comment.content_hash?'Original version unavailable':'Earlier version'}</span>`:''}</article>`,day=>`<p class="chat-day">${escape(day)}</p>`).join('');
    chatThreads.mount(list,comments,{context,focus:threadFocus,...threadReplyOptions(item)});
    deckPresence.renderComments();
    showListener();
    slideQuestions.mount(list,comments,deck.id,item.id);slideDesignOptions?.mountCards();elementAlternatives?.mountCards();
    if(changedContext&&pendingQuestions){list.querySelector('[data-question-state="open"]')?.scrollIntoView({block:'nearest'});}else if(changedContext||atEnd)list.scrollTop=list.scrollHeight;
    slideQuestions.restoreFocus(list,focused);
  }

  /** Display one selected slide without losing unsaved per-slide work. */
  /** Resolve the viewer only after the server has identified this workspace mode. */
  function syncPresentationLink(){
    const link=$('present-link'),item=slide();
    if(!item||deploymentMode===null){link.removeAttribute('href');link.setAttribute('aria-disabled','true');link.tabIndex=-1;presentationWarmup.update(null);return;}
    link.href=studioPath(`/decks/${encodeURIComponent(deck.id)}/${deploymentMode==='hosted'?'presenter':'index.html'}?present=1#${encodeURIComponent(item.id)}`);
    link.removeAttribute('aria-disabled');link.removeAttribute('tabindex');
    presentationWarmup.update(deploymentMode==='local'?link.href:null);
  }
  const deliveryReview=window.StudioDeliveryReview.create({
    api, current:()=>deck, canReview:()=>!sharedEditor||['comment','edit'].includes(deck?.access_role),
    updatePending:()=>!!pendingDeck||switchingDeck, toast,
  });
  function render(){const item=slide();if(!item)return;deliveryReview.sync(deck.id);renderVoiceFeedback();$('instructions-button').hidden=deck.authoring_instructions===undefined;if(window.SlideConversations.migrateDraft(feedbackDrafts,deck))draftStore.persist();watchDeck(deck.id);renderChangeStatus();document.querySelector('.workspace').classList.remove('is-empty');const index=deck.slides.indexOf(item),draft=drafts.get(key()),commentDraft=feedbackDraft();$('chat-slide-number').textContent=String(index+1).padStart(2,'0');$('chat-slide-title').textContent=item.title;$('chat-slide-title').title=item.title;$('feedback-slide-context').innerHTML=svg('slide')+`<span>${String(index+1).padStart(2,'0')}</span>`;$('feedback-slide-context').title=`Slide ${index+1}: ${item.title} · Included with every message`;$('feedback-slide-context').setAttribute('aria-label',`Context: slide ${index+1}, ${item.title}`);$('slide-eyebrow').textContent=`${String(index+1).padStart(2,'0')} / ${String(deck.slides.length).padStart(2,'0')}`;$('slide-eyebrow').title=`Version ${item.revision}`;$('slide-title').textContent=item.title;iconButton($('approve-button'),'check',item.approved?'Approved':'Approve',true);$('approve-button').classList.toggle('is-approved',item.approved);$('approve-button').setAttribute('aria-pressed',String(item.approved));$('approve-button').title=item.approved?'Click to return this slide to needs review':'Approve this exact slide version';$('prev-slide').disabled=index===0;$('next-slide').disabled=index===deck.slides.length-1;syncPresentationLink();
    $('static-fallback-warning').hidden=!item.static_fallback_stale;
    const nextKey=`${deck.id}/${item.id}/${item.content_hash}/${deck.design_hash||item.content_hash}`;currentTarget=commentDraft?.target||null;if(previewKey!==nextKey){elementEditor.select(null);if(draft?.notes!==undefined)$('notes-panel').open=true;selectedElement=null;selectedElements=[];$('group-selection-boxes').replaceChildren();$('selection-box').hidden=true;$('hover-box').hidden=true;if(!sorter.isOpen()){previewKey=nextKey;loadPreview($('preview'),item,deck.id);}}
    const note=noteAutosave.observe(key(),item.notes,draft,item.notes_revision);noteBaseline=note.expected;if($('notes').value!==note.value)$('notes').value=note.value;$('notes').disabled=false;$('notes').readOnly=sharedEditor&&deck.access_role!=='edit';if(sharedEditor){document.documentElement.dataset.sharedRole=deck.access_role;$('shared-deck-role').hidden=false;$('shared-deck-role').textContent={view:'Can view',comment:'Can comment',edit:'Can edit'}[deck.access_role]||'';}if($('feedback-text').value!==(commentDraft?.feedback||''))$('feedback-text').value=commentDraft?.feedback||'';renderRecipient(commentDraft?.agent_id||(commentDraft?.ask_agent?ownChatAgent()?.id:'')||'');nativeConversation.setAgentToggle($('chat-ask-agent'),!!commentDraft?.ask_agent&&(!commentDraft?.agent_id||commentDraft.agent_id===ownChatAgent()?.id),ownChatAgent());notesDirty();renderVisibility();renderTarget();renderAgentContext(item);$('source-count').textContent=item.sources.length;$('sources').innerHTML=item.sources.map(source=>source.url?`<a href="${escape(sourceURL(source.url))}" target="_blank" rel="noopener">${escape(source.label)} ↗</a>`:`<p>${escape(source.label)}</p>`).join('')||'<p>No sources.</p>';renderComments(item);renderWorkflow();renderStart();updateComposer();document.title=`${deck.title} · Artifact Studio`;history.replaceState(null,'',`?deck=${encodeURIComponent(deck.id)}#${encodeURIComponent(selectedId)}`);}
  /** Keep visibility separate from review state and content drafts. */
  function renderVisibility(){const item=slide();$('share-artifact').disabled=!item;$('view-artifact').disabled=!item;iconButton($('hide-slide'),item?.hidden?'eyeOff':'eye',item?.hidden?'Unhide slide':'Hide slide');$('hide-slide').classList.toggle('is-hidden',!!item?.hidden);$('hide-slide').disabled=visibilityBusy||slideActions.isBusy()||!item;}
  async function setHidden(id,ids=[id]){
    if(!canEditShared())return;
    if(visibilityBusy||slideActions.isBusy()||slideDesignOptions?.isBusy()||elementAlternatives?.isBusy()||!deck)return;
    const deckId=deck.id,items=(pendingDeck||deck).slides.filter(item=>ids.includes(item.id));if(!items.length)return;
    const hidden=items.some(item=>!item.hidden);
    visibilityBusy=true;orderEpoch++;updateComposer();renderVisibility();renderRail();$('toggle-slide-hidden').disabled=true;
    try{await api(`/api/decks/${deckId}/slides-visibility`,{slide_ids:items.map(item=>item.id),hidden,expected_hidden:Object.fromEntries(items.map(item=>[item.id,!!item.hidden]))});const latest=await api(`/api/decks/${deckId}`);if(deck?.id!==deckId)return;for(const snapshot of [deck,pendingDeck]){for(const target of snapshot?.slides||[]){if(!ids.includes(target.id))continue;target.hidden=hidden;const saved=latest.slides.find(item=>item.id===target.id);if(saved&&['id','title','html','notes','sources','agent','hidden','revision'].every(name=>JSON.stringify(target[name])===JSON.stringify(saved[name])))target.expected_hash=saved.expected_hash;}}renderRail();}
    catch(error){toast(error.message,true);}
    finally{visibilityBusy=false;orderEpoch++;updateComposer();renderVisibility();renderRail();$('toggle-slide-hidden').disabled=false;void refresh();}
  }
  const referencePin=window.PresentationReferencePin.create($('slide-reference-dialog'),{api,iconButton});
  const pinCommand=$('slide-reference-command');
  iconButton(pinCommand,'pin','Design reference…',true);
  pinCommand.addEventListener('click',()=>{
    if(!canEditShared()||menuSlide?.deckId!==deck?.id||slideOrder.selection().length!==1)return;
    const item=deck.slides.find(candidate=>candidate.id===menuSlide.id);
    slideMenu.close(true);
    if(item)referencePin.open({deckId:deck.id,slideId:item.id,title:item.title,contentHash:item.content_hash});
  });
  const slideMenu=window.SlideMenu.create({menu:$('slide-menu'),returnFocus:()=>menuSlide?.deckId===deck?.id?$('slides').querySelector(`[data-id="${CSS.escape(menuSlide.id)}"]`):null});
  for(const control of $('slide-menu').querySelectorAll('[data-slide-submenu]')){const kind=control.dataset.slideSubmenu;iconButton(control,({copy:'copy',export:'download',organize:'slides'})[kind],({copy:'Copy',export:'Export',organize:'Organize'})[kind],true);control.insertAdjacentHTML('beforeend','<span class="slide-submenu-arrow" aria-hidden="true">›</span>');}
  async function openSlideMenu(id,point){
    if(visibilityBusy||slideOrder.isBusy()||slideActions.isBusy())return;
    const menu=$('slide-menu'),button=$('toggle-slide-hidden'),count=slideOrder.selection().length,selection=$('slide-menu-selection');selection.hidden=count<2;selection.innerHTML=svg('slides')+`<span>${count} selected</span>`;selection.setAttribute('aria-label',`${count} slides selected`);menuSlide={deckId:deck.id,id,contentHash:slide().content_hash};const hide=(pendingDeck||deck).slides.some(item=>slideOrder.selection().includes(item.id)&&!item.hidden);iconButton(button,hide?'eye':'eyeOff',`${hide?'Hide':'Unhide'} ${count>1?'selected slides':'slide'}`,true);for(const control of menu.querySelectorAll('[data-slide-action]')){const action=control.dataset.slideAction;iconButton(control,{add:'slideAdd',duplicate:'copy',delete:'trash'}[action],{add:'New slide',duplicate:count>1?'Duplicate slides':'Duplicate slide',delete:count>1?'Delete slides':'Delete slide'}[action],true);control.disabled=action==='delete'?count===(pendingDeck||deck).slides.length:action==='add'?(pendingDeck||deck).slides.length>=100:(pendingDeck||deck).slides.length+count>100;}
    for(const control of menu.querySelectorAll('[data-slide-action],[data-slide-move],#toggle-slide-hidden,[data-slide-submenu=copy],[data-slide-submenu=organize], [data-slide-extra]:not([data-slide-extra^=export])'))control.hidden=!canEditShared();
    for(const control of menu.querySelectorAll('[data-slide-extra]')){const action=control.dataset.slideExtra;iconButton(control,({comment:'chat',present:'present',history:'history',copyimage:'image',copylink:'copy',favorite:'star',section:'sectionAdd',selectall:'slides',exporthtml:'code',exportpdf:'pdf'})[action],({comment:count>1?'New comment on slide '+((pendingDeck||deck).slides.findIndex(item=>item.id===id)+1):'New comment',present:'Present from here',history:'Version history',copyimage:'Copy as image',copylink:'Copy slide link',favorite:window.FavoriteSlides.actionLabel(window.FavoriteSlides.has('slide',deck.id,id)),section:'Add section',selectall:'Select all slides',exporthtml:'HTML',exportpdf:'PDF'})[action],true);control.disabled=(action==='history'||action==='copyimage')&&count>1||action==='copyimage'&&copyingSlideImage;}
    for(const control of menu.querySelectorAll('[data-slide-move]')){const action=control.dataset.slideMove;iconButton(control,action,{up:'Move up',down:'Move down',first:'Move to beginning',last:'Move to end'}[action],true);control.disabled=!slideOrder.canMove(action);}
    pinCommand.hidden=!canEditShared();
    pinCommand.disabled=count!==1;
    const anchor=$('slides').querySelector(`[data-id="${CSS.escape(id)}"]`).getBoundingClientRect();slideMenu.open({...point,anchor});
  }
  $('slide-menu').addEventListener('click',async event=>{
    const control=event.target.closest('[data-slide-extra]');if(!control||control.disabled||menuSlide?.deckId!==deck?.id)return;
    const id=menuSlide.id;slideMenu.close();
    if(control.dataset.slideExtra==='exporthtml'||control.dataset.slideExtra==='exportpdf'){
      const format=control.dataset.slideExtra==='exportpdf'?'pdf':'html',ids=slideOrder.selection();
      const selected=deck.slides.filter(item=>ids.includes(item.id));
      void sharing.open({scope:'artifact',id:deck.id,title:deck.title,presentation:true,format,
        slide_ids:ids,...window.ArtifactSharing.slideCounts(selected)});
      return;
    }
    if(control.dataset.slideExtra==='copyimage'){
      if(copyingSlideImage)return;const context=menuSlide;copyingSlideImage=true;toast('Preparing slide image…');
      try{await window.ImageExport.copy(`/api/decks/${encodeURIComponent(context.deckId)}/slides/${encodeURIComponent(context.id)}/image`,{content_hash:context.contentHash});toast('Slide image copied.');}
      catch(error){toast(error.message,true);}
      finally{copyingSlideImage=false;$('slide-menu').querySelector('[data-slide-extra=copyimage]').disabled=slideOrder.selection().length>1;if(deck?.id===context.deckId&&document.activeElement===document.body)$('slides').querySelector(`[data-id="${CSS.escape(context.id)}"]`)?.focus();}
      return;
    }
    if(control.dataset.slideExtra==='favorite'){const deckId=deck.id;await window.FavoriteSlides.toggle('slide',deckId,id);if(deck?.id===deckId&&document.activeElement===document.body)$('slides').querySelector(`[data-id="${CSS.escape(id)}"]`)?.focus();return;}
    if(control.dataset.slideExtra==='selectall'){slideOrder.setSelection(deck.slides.map(item=>item.id));return;}
    if(control.dataset.slideExtra==='section'){$('add-section').click();return;}
    if(control.dataset.slideExtra==='comment'){
      const deckId=deck.id;
      if(id!==selectedId&&!await choose(id))return;
      if(sorter.isOpen()&&!await sorter.edit())return;
      if(deck?.id!==deckId||selectedId!==id||sorter.isOpen())return;
      workspacePanels.openChat();
      $('feedback-text').focus();
      return;
    }
    if(control.dataset.slideExtra==='present'){$('present-link').click();return;}
    if(control.dataset.slideExtra==='history'){if(await finishEdits()&&await noteAutosave.flush(key()))versions.open({kind:'slide',deckId:deck.id,slideId:id,title:slide().title,readOnly:!canEditShared()});return;}
    if(control.dataset.slideExtra==='copylink'){const url=new URL(location.origin+studioHome+'?deck='+encodeURIComponent(deck.id)+'#'+encodeURIComponent(id));try{await navigator.clipboard.writeText(url.href);toast('Slide link copied.');}catch{toast(url.href,true);}}
  });
  const presentationMenu=window.ElementCommands.menu({doc:document,id:'presentation-share-context-menu',onError:message=>toast(message,true)});
  document.addEventListener('contextmenu',event=>{
    const anchor=event.target.closest('#deck-switcher');
    if(!anchor||!deck||!window.StudioInvitation?.available)return;
    event.preventDefault();
    const target={kind:'artifact',id:deck.id,title:deck.title,anchor};
    presentationMenu.show({x:event.clientX,y:event.clientY,focus:anchor,commands:[{label:'Share link…',icon:svg('share'),run:()=>window.StudioInvitation.open(target)}]});
  });
  const canvasMenu=window.ElementCommands.menu({doc:document,id:'canvas-context-menu',onError:message=>toast(message,true)});
  function showCanvasMenu(point){if(!canEditShared()||!deck||visibilityBusy||slideActions.isBusy())return;canvasMenu.panel.setAttribute('aria-label','Slide workspace');canvasMenu.show({...point,focus:$('preview'),commands:[
    {label:'New slide',icon:svg('slideAdd'),run:()=>slideActions.run('add')},
    {label:'Add section',icon:svg('sectionAdd'),run:()=>$('add-section').click()},
    {separator:true},{label:'Select all slides',icon:svg('slides'),keys:/Mac/.test(navigator.platform)?'⌘A':'Ctrl+A',run:()=>slideOrder.setSelection(deck.slides.map(item=>item.id))},
    {label:'Version history',icon:svg('history'),run:()=>$('version-history').click()},
    {label:'Present from here',icon:svg('present'),run:()=>$('present-link').click()}
  ]});}
  document.addEventListener('contextmenu',event=>{if(event.defaultPrevented||document.body.classList.contains('workspace-clean-view')||window.ElementCommands.typing(event.target))return;const blankRail=event.target.closest('#slides')&&!event.target.closest('[data-id],.section-header');if(blankRail||event.target.closest('#preview-wrap')&&!event.target.closest('button,input,textarea,#selection-box,#element-properties')){event.preventDefault();showCanvasMenu({x:event.clientX,y:event.clientY});}});
  $('hide-slide').addEventListener('click',()=>setHidden(selectedId));
  $('toggle-slide-hidden').addEventListener('click',()=>{const target=menuSlide;slideMenu.close();if(target?.deckId===deck?.id)void setHidden(target.id,slideOrder.selection());});
  $('slide-menu').addEventListener('click',event=>{const control=event.target.closest('[data-slide-move],[data-slide-action]');if(!control||control.disabled)return;slideMenu.close();if(control.dataset.slideAction)void slideActions.run(control.dataset.slideAction);else void slideOrder.move(control.dataset.slideMove);});
  /** Choose a slide and restore any draft feedback attached to it. */
  async function choose(id){const request=++selectionEpoch,deckId=deck?.id;if(visibilityBusy||slideActions.isBusy()||slideDesignOptions?.isBusy()||elementAlternatives&&!await elementAlternatives.finish()||!await finishEdits()||request!==selectionEpoch||deck?.id!==deckId||!deck.slides.some(item=>item.id===id))return false;retainDraft();await voice?.stop();if(request!==selectionEpoch||deck?.id!==deckId)return false;void noteAutosave.flush(key());if(pendingDeck){deck=pendingDeck;pendingDeck=null;$('update-banner').hidden=true;}selectedId=id;slideSections?.reveal(id);renderRail();render();if(!sorter.isOpen())void markOpened();$('slides').querySelector('[aria-current="true"]')?.scrollIntoView({block:'nearest'});return true;}
  const slideOrder=window.SlideOrder.create({
    rail:$('slides'),read:()=>deck?{deckId:deck.id,ids:(pendingDeck||deck).slides.map(item=>item.id),activeId:selectedId,sections:(pendingDeck||deck).sections,sectionsHash:(pendingDeck||deck).sections_hash}:null,
    layout:()=>sorter.isOpen()?'grid':'list',activate:async id=>{if(await choose(id))await sorter.edit();},onBusy:()=>{sorter.sync();slideSections?.sync(pendingDeck||deck);},
    open:choose,contextMenu:openSlideMenu,command:action=>slideActions.run(action),undoAction:()=>slideActions.undo(),blocked:()=>slideActions.isBusy()||visibilityBusy||!!slideSections?.isBusy()||!!slideDesignOptions?.isBusy()||!!elementAlternatives?.isBusy(),drop:point=>slideSections?.drop(point),
    notify:(message,undo)=>toast(message,false,undo?{label:'Undo',run:undo}:null),
    save:async(ids,expected,options)=>{
      const deckId=deck.id;retainDraft();orderEpoch++;
      try{
        const sections=options.sections??window.SlideSections.moveMembers(options.expectedSections,expected,ids,options.moving,options.targetSection);const saved=await api(`/api/decks/${deckId}/slide-order`,{slide_ids:ids,expected_slide_ids:expected,sections,expected_sections_hash:options.expectedHash});
        if(deck?.id!==deckId)return false;
        applyLayout(saved);slideSections.reveal(selectedId);
        renderRail();render();return true;
      }catch(error){toast(error.message,true);return false;}
      finally{orderEpoch++;setTimeout(()=>void refresh(),0);}
    }
  });
  const sorter=window.SlideSorter.create({
    workspace:document.querySelector('.workspace'),rail:$('slides'),preview:$('preview-wrap'),canvas:document.querySelector('.canvas-area'),
    controls:{editButton:$('edit-view'),gridButton:$('sorter-view'),minus:$('zoom-out'),plus:$('zoom-in'),range:$('view-zoom'),value:$('zoom-value'),fit:$('fit-view'),status:$('view-status')},
    read:()=>deck?{count:deck.slides.length,index:deck.slides.findIndex(item=>item.id===selectedId)}:null,
    blocked:()=>visibilityBusy||slideOrder.isBusy()||slideOrder.isDragging()||slideActions.isBusy()||switchingDeck||feedbackSending||!!slideSections?.isBusy(),
    prepare:async()=>{if(!await finishEdits())return false;if(animationPreview.isPlaying())animationPreview.stop();if($('object-panel').matches(':popover-open'))$('object-panel').hidePopover();return true;},
    edit:async id=>{if(await choose(id))await sorter.edit();},
    onChange:()=>{if(!deck)return;retainDraft();renderRail();render();if(!sorter.isOpen()){if($('preview').contentDocument?.body?.dataset.previewKey===slide().content_hash){bindPreview();objectPicker.refresh();}void markOpened();}}
  });
  const objectPicker=window.SlideObjects.create({
    button:$('objects-button'),panel:$('object-panel'),frame:$('preview'),
    onSelect:(element,additive)=>selectElement(element,false,additive),
    onHover:element=>{hoverElement=element;placeBox($('hover-box'),element);if(element)$('hover-box').querySelector('span').textContent=labelFor(element);}
  });
  const slideActions=window.SlideActions.create({
    read:()=>deck?{...(pendingDeck||deck),activeId:selectedId}:null,
    selection:()=>slideOrder.selection(),request:api,
    prepare:async({action,ids}={})=>{
      if(slideSections?.isBusy()||slideOrder.isBusy()||visibilityBusy||feedbackSending||switchingDeck||slideDesignOptions?.isBusy()||elementAlternatives?.isBusy()||!await finishEdits())return false;
      retainDraft();
      if(['delete','duplicate'].includes(action)){
        const original=pendingDeck||deck,order=original.slides.map(item=>item.id);
        for(const id of ids){
          const name=`${deck.id}/${id}`;
          do{if(!await noteAutosave.flush(name)){toast('Retry or review this slide’s notes before changing it.',true);return false;}}while(noteAutosave.state(name)?.dirty);
        }
        const fresh=await api(`/api/decks/${encodeURIComponent(original.id)}`);
        const unchangedLayout=JSON.stringify(order)===JSON.stringify(fresh.slides.map(item=>item.id))&&original.sections_hash===fresh.sections_hash;
        const fields=['id','title','html','interactive_html','sources','revision','hidden','agent','notes'];
        const matching=ids.every(id=>{const before=original.slides.find(item=>item.id===id),after=fresh.slides.find(item=>item.id===id);return before&&after&&JSON.stringify(fields.map(field=>before[field]))===JSON.stringify(fields.map(field=>after[field]));});
        if(!unchangedLayout||!matching){toast('The slide changed. Review the latest version and try again.',true);return false;}
        // Refresh tokens only after proving that the reviewed source is unchanged.
        for(const id of ids){
          const item=fresh.slides.find(item=>item.id===id);
          for(const snapshot of [deck,pendingDeck])if(snapshot?.id===original.id){const target=snapshot.slides.find(slide=>slide.id===id);if(target){target.expected_hash=item.expected_hash;target.notes_revision=item.notes_revision;}}
          if(noteAutosave.state(`${original.id}/${id}`))noteAutosave.observe(`${original.id}/${id}`,item.notes,null,item.notes_revision);
        }
      }
      return true;
    },
    onBusy:busy=>{orderEpoch++;$('slides').setAttribute('aria-busy',String(busy));updateComposer();renderVisibility();if(deck)renderRail();},
    notify:(message,undo,error=false)=>toast(message,error,undo?{label:error?'Retry':'Undo',run:undo}:null),
    apply:async(result,command)=>{
      if(deck?.id!==command.deckId)return false;
      const previous=pendingDeck||deck,snapshot=await api(`/api/decks/${encodeURIComponent(command.deckId)}`);
      if(deck?.id!==command.deckId)return false;
      if(result.action==='duplicate')result.selected_ids.forEach((source,index)=>{const note=drafts.get(`${command.deckId}/${source}`);if(note?.notes!==undefined){const copy=snapshot.slides.find(item=>item.id===result.added_ids[index]);drafts.set(`${command.deckId}/${copy.id}`,{...note,expected_notes:copy.notes});}});
      const added=result.added_ids.filter(id=>snapshot.slides.some(item=>item.id===id));
      const priorIndex=previous.slides.findIndex(item=>item.id===selectedId);
      const survivors=new Set(snapshot.slides.map(item=>item.id));
      const neighbour=previous.slides.slice(priorIndex+1).find(item=>survivors.has(item.id))||previous.slides.slice(0,priorIndex).findLast(item=>survivors.has(item.id));
      deck=snapshot;pendingDeck=null;$('update-banner').hidden=true;
      selectedId=added[0]||(survivors.has(selectedId)?selectedId:neighbour?.id||snapshot.slides[0].id);
      slideSections.reveal(selectedId);
      draftStore.persist();
      if(result.action==='delete')slideOrder.recordAction(result.operation_id,()=>slideActions.restore(command.deckId,result.operation_id));
      else if(result.action==='restore')slideOrder.consumeAction(result.deletion_id);
      else slideOrder.resetHistory();
      renderRail();render();slideOrder.setSelection(added.length?added:[selectedId]);
      $('slides').querySelector(`[data-id="${CSS.escape(selectedId)}"]`)?.focus({preventScroll:true});$('slides').querySelector('[aria-current="true"]')?.scrollIntoView({block:'nearest'});
      return true;
    }
  });
  slideSections=window.SlideSections.create({
    rail:$('slides'),read:()=>pendingDeck||deck,active:()=>selectedId,escape,svg,toast,
    blocked:()=>visibilityBusy||slideOrder.isBusy()||slideOrder.isDragging()||slideActions.isBusy()||feedbackSending||switchingDeck||!!slideDesignOptions?.isBusy()||!!elementAlternatives?.isBusy(),
    prepare:async()=>{if(!await finishEdits())return false;retainDraft();return true;},
    onBusy:()=>{orderEpoch++;updateComposer();sorter.sync();},
    save:async(ids,sections,baseline)=>{const before={ids:baseline.slides.map(item=>item.id),sections:structuredClone(baseline.sections||[])};orderEpoch++;try{const saved=await api(`/api/decks/${baseline.id}/sections`,{slide_ids:ids,sections,expected_slide_ids:baseline.slides.map(item=>item.id),expected_sections_hash:baseline.sections_hash});if(deck?.id!==baseline.id)throw new Error('The presentation changed.');applyLayout(saved);slideOrder.recordLayout(before,{ids:saved.slide_ids,sections:saved.sections});renderRail();render();}finally{orderEpoch++;setTimeout(()=>void refresh(),0);}}
  });
  iconButton($('add-section'),'sectionAdd','Add section');
  const projectFiles=window.SlideProjects.init({
    toast,read:()=>deck,labelFor,
    showIssue:async(deckId,item,index)=>{
      if(deck?.id!==deckId||!await choose(item.id))return;
      if(sorter.isOpen())await sorter.edit();
      workspacePanels.closeChatDrawer();
      if(slide()?.content_hash!==item.content_hash){toast('The slide changed. Check PowerPoint compatibility again.',true);return;}
      const doc=await waitForSlidePreview(deckId,item.id,item.content_hash);
      if(!doc)return;
      const article=doc.querySelector('.slide'),element=index>0?article?.querySelectorAll('*')[index-1]:article;
      if(!element)return;
      $('preview').focus();
      const outline=document.createElement('div');
      outline.className='element-box selected';
      $('group-selection-boxes').append(outline);
      placeBox(outline,element);
      outline.scrollIntoView({block:'nearest',inline:'nearest'});
      setTimeout(()=>outline.remove(),6000);
    },
    capture:async()=>{
      await voice.stop();
      if(elementEditor.isEditing()||!groupEditor.finish())throw new Error('Send or cancel the edit before saving or opening a project.');
      if(deck)await noteAutosave.flushAll(deck.id+'/');
      retainDraft();if(!deck)return {};
      const prefix=deck.id+'/';
      let presenter_notes={};try{presenter_notes=JSON.parse(localStorage.getItem(`artifact-studio:presenter-notes:${deck.id}`)||'{}');}catch{}
      return {active_slide_id:selectedId,...sorter.snapshot(),notes:Object.fromEntries([...drafts].filter(([name,value])=>name.startsWith(prefix)&&value.notes!==undefined).map(([name,value])=>[name.slice(prefix.length),value])),feedback:Object.fromEntries([...feedbackDrafts].filter(([name,value])=>name.startsWith(prefix)&&!(nativeChat&&name.endsWith('/private'))&&(value.feedback.trim()||value.target||value.voice_segments?.length)).map(([name,{ask_agent:_askAgent,agent_id:_agentId,agent_generation:_agentGeneration,...value}])=>[name.slice(prefix.length),value])),presenter_notes,question_answers:slideQuestions.exportDrafts(deck.id),collapsed_sections:slideSections.capture(deck.id),open_panels:[['notes','notes-panel'],['sources',null],['agent','agent-panel']].filter(([name,id])=>(id?$(id):document.querySelector('.sources-panel')).open).map(([name])=>name)};

    },
    restore:async opened=>{
      await voice.stop();
      const state=opened.client,prefix=opened.deck_id+'/';
      slideQuestions.importDrafts(opened.deck_id,state.question_answers);
      for(const [id,value] of Object.entries(state.notes||{}))drafts.set(prefix+id,value);
      for(const [id,value] of Object.entries(state.feedback||{}))feedbackDrafts.set(prefix+id,value);
      if(Object.keys(state.presenter_notes||{}).length)localStorage.setItem(`artifact-studio:presenter-notes:${opened.deck_id}`,JSON.stringify(state.presenter_notes));
      draftStore.persist();history.replaceState(null,'',`?deck=${encodeURIComponent(opened.deck_id)}#${encodeURIComponent(state.active_slide_id||'')}`);await start(opened.deck_id,{acknowledge:false});recoverPresenterNotes();
      for(const [name,id] of [['notes','notes-panel'],['sources',null],['agent','agent-panel']])(id?$(id):document.querySelector('.sources-panel')).open=(state.open_panels||[]).includes(name);
      await sorter.restore(state);slideSections.restore(opened.deck_id,state.collapsed_sections);
    }
  });
  /** Poll durable state while preserving a user's in-progress review of an older version. */
  async function refresh(force=false){
    if(!deck)return;
    if(isLoading||switchingDeck||slideSections?.isBusy()||presentationActions.isBusy()||slideOrder.isBusy()||slideOrder.isDragging()||slideActions.isBusy()||slideDesignOptions?.isBusy()||elementAlternatives?.isBusy()){
      refreshQueued=true;return;
    }
    refreshQueued=false;
    isLoading=true;
    const refreshingId=deck.id;
    try{
      const current=deck,deckId=current.id,epoch=orderEpoch,notesRevision=noteAutosave.revision;
      const result=await readDeck(deckId,deckValidator);
      if(notesRevision!==noteAutosave.revision){refreshQueued=true;return;}
      if(deck!==current||switchingDeck||presentationActions.isBusy())return;
      if(epoch!==orderEpoch||slideOrder.isBusy()||slideOrder.isDragging()||slideActions.isBusy()){refreshQueued=true;return;}
      if(collaborationChat)await refreshConversation(deckId);
      else if(window.StudioInvitation?.available)await refreshConversation(deckId);
      if(deck!==current||switchingDeck||presentationActions.isBusy())return;
      if(notesRevision!==noteAutosave.revision||epoch!==orderEpoch){refreshQueued=true;return;}
      if(!collaborationChat){
        listenerUnverified=false;
        if(!result.snapshot)showListener();
      }
      const snapshot=result.snapshot||pendingDeck;
      if(!snapshot)return;
      if(nativeChat&&!sharedEditor&&result.snapshot)legacyWorkflow=snapshot.workflow;
      const contentChanged=snapshot.slides.find(item=>item.id===selectedId)?.content_hash!==slide()?.content_hash;
      const holdPreview=previewBusy()||voice?.isActive()||(!previewUpdates.enabled&&!force);
      if(!result.snapshot&&contentChanged&&holdPreview)return;
      if(collaborationChat)snapshot.workflow=conversationWorkflow();
      deckValidator=result.validator;
      if(JSON.stringify(snapshot)===JSON.stringify(deck)){
        pendingDeck=null;
        $('update-banner').hidden=true;
        renderWorkflow();
        renderStart();
        return;
      }
      if(contentChanged&&holdPreview){pendingDeck=snapshot;deck.workflow=snapshot.workflow;renderWorkflow();renderRail(snapshot);renderChangeStatus();$('update-banner').hidden=false;return;}
      retainDraft();deck=snapshot;pendingDeck=null;$('update-banner').hidden=true;
      if(!deck.slides.some(item=>item.id===selectedId))selectedId=deck.slides[0].id;
      renderRail();render();
    }catch(error){uncertainListener(refreshingId);if(sharedEditor&&error.status===404){location.replace(studioHome);return;}toast(error.message,true);}
    finally{isLoading=false;if(refreshQueued){refreshQueued=false;void refresh();}}
  }
  /** Keep save acknowledgements and unsent text separate, including across slide switches. */
  function persistDrafts(){draftsAvailable=draftStore.persist();if(!draftsAvailable&&!draftWarning){draftWarning=true;toast('Draft recovery is unavailable in this browser.',true);}}
  function updateSavedNotes(name,value,version=null){
    const [deckId,id]=name.split('/');
    for(const snapshot of [deck,pendingDeck])if(snapshot?.id===deckId){const item=snapshot.slides.find(item=>item.id===id);if(item){item.notes=value;if(Number.isInteger(version))item.notes_revision=version;}}
  }
  let noteWriteQueue=Promise.resolve();
  const noteAutosave=window.SlideNotesAutosave.create({
    read:async name=>{const [deckId,id]=name.split('/'),snapshot=await api(`/api/decks/${encodeURIComponent(deckId)}`);return snapshot.slides.find(item=>item.id===id);},
    write:(name,body)=>{
      const [deckId,id]=name.split('/');
      const task=noteWriteQueue.catch(()=>{}).then(()=>api(`/api/decks/${encodeURIComponent(deckId)}/slides/${encodeURIComponent(id)}/notes`,body,{keepalive:new TextEncoder().encode(JSON.stringify(body)).length<60000}));
      noteWriteQueue=task;return task;
    },
    saved:updateSavedNotes,
    change:(name,state)=>{
      drafts.set(name,state.draft||{});persistDrafts();
      if(name===key()){noteBaseline=state.expected;notesDirty(state);}
      libraryControls?.setLocalState(noteAutosave.status());
    }
  });
  async function saveNotes(){await noteAutosave.flush(key(),{retry:true});}
  function notesDirty(state=noteAutosave.state(key())){
    if(!state)return;
    const label=({saved:'Saved',pending:'Saving…',saving:'Saving…',error:'Not saved',conflict:'Needs review'})[state.phase];
    if($('notes-state').textContent!==label)$('notes-state').textContent=label;
    $('notes-state').dataset.phase=state.phase;$('notes-state').title='Speaker notes save automatically on this device.';
    $('notes-error-panel').hidden=!['error','conflict'].includes(state.phase);
    $('notes-error').textContent=draftsAvailable?state.error:'Draft recovery is unavailable. Keep this tab open until notes are saved.';
    $('save-notes').hidden=state.phase!=='error';$('review-notes').hidden=state.phase!=='conflict';
  }
  let noteConflict=null;
  /** Bring an interrupted presenter's private notes back to the editor for recovery. */
  function recoverPresenterNotes(){
    if(!deck||sharedEditor)return;
    const storageKey=`artifact-studio:presenter-notes:${deck.id}`;
    try{
      const pending=JSON.parse(localStorage.getItem(storageKey)||'{}');
      for(const [id,draft] of Object.entries(pending)){
        const item=deck.slides.find(item=>item.id===id);
        if(!item||typeof draft?.notes!=='string'||typeof draft?.expected!=='string')continue;
        const restored={notes:draft.notes,expected_notes:draft.expected,
          ...(typeof draft.pending==='string'?{pending_notes:draft.pending}:{}),
          ...(typeof draft.version==='string'&&/^\d+$/.test(draft.version)?{expected_revision:Number(draft.version)}:{})};
        if(noteAutosave.recover(`${deck.id}/${id}`,item.notes,restored,item.notes_revision))delete pending[id];
      }
      if(Object.keys(pending).length)localStorage.setItem(storageKey,JSON.stringify(pending));else localStorage.removeItem(storageKey);
    }catch{}
  }
  async function resumeAfterPresentation(id,preview){await refresh();recoverPresenterNotes();if(!preview&&!liveProposalContext()&&deck?.slides.some(item=>item.id===id))await choose(id);}
  $('review-notes').addEventListener('click',async()=>{
    const name=key(),[deckId,id]=name.split('/');
    try{
      const snapshot=await api(`/api/decks/${encodeURIComponent(deckId)}`),item=snapshot.slides.find(item=>item.id===id);
      if(name!==key()||!item||noteAutosave.state(name)?.phase!=='conflict')return;
      noteConflict={name,canonical:item.notes,version:item.notes_revision};$('notes-conflict-draft').value=noteAutosave.state(name).value;
      $('notes-conflict-saved').value=item.notes;$('notes-conflict-error').textContent='';$('notes-conflict-dialog').showModal();
    }catch(error){$('notes-error').textContent=error.message;}
  });
  async function resolveNotes(keepDraft){
    const conflict=noteConflict;if(!conflict)return;
    for(const id of ['use-saved-notes','keep-draft-notes','close-notes-conflict'])$(id).disabled=true;
    try{
      if(await noteAutosave.resolve(conflict.name,conflict.canonical,keepDraft,conflict.version)){
        if(!keepDraft)updateSavedNotes(conflict.name,conflict.canonical,conflict.version);
        if(conflict.name===key())$('notes').value=noteAutosave.state(conflict.name).value;
        $('notes-conflict-dialog').close();
      }else $('notes-conflict-error').textContent='Could not save this choice. Close this dialog and review the latest saved notes.';
    }finally{for(const id of ['use-saved-notes','keep-draft-notes','close-notes-conflict'])$(id).disabled=false;}
  }
  $('use-saved-notes').addEventListener('click',()=>void resolveNotes(false));
  $('keep-draft-notes').addEventListener('click',()=>void resolveNotes(true));
  $('close-notes-conflict').addEventListener('click',()=>$('notes-conflict-dialog').close());
  window.addEventListener('online',()=>void noteAutosave.flushAll('',{retry:true}));
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'){retainDraft();void noteAutosave.flushAll();}});
  window.addEventListener('pagehide',()=>{retainDraft();void noteAutosave.flushAll();});
  $('retry-preview').addEventListener('click',async()=>{if(!await finishEdits())return;loadPreview($('preview'),slide(),deck.id);railSignature='';renderRail();});
  async function copyAgentPrompt(){
    try{await window.ArtifactSession.get();}catch(error){toast(error.message,true);return;}
    if(window.artifactStudioSession?.mode==='hosted'){
      const prompt=`Work on ${deck?`presentation ${deck.title} (deck ID: ${deck.id})`:'this shared workspace'}. Connect to ${window.artifactStudioSession.mcp_url} with your configured ${window.artifactStudioSession.auth_provider==='cloudflare'?'Cloudflare service credentials':'server authentication'}, discover the available MCP tools, read the workspace context and released feedback, preserve notes, and visually check your changes. For automatic review, discover start_live_review and read get_authoring_guide(topic="live_review"); install and trust the lightweight client hooks on this agent host.`;
      try{await navigator.clipboard.writeText(prompt);toast('Prompt copied.');}catch{toast('Copy is unavailable.',true);}return;
    }
    const target=deck?`deck_id="${deck.id}"`:'';
    const task=deck?`Work on presentation "${deck.title}" (deck ID: ${deck.id}). Call get_working_context(${target}, include_discovery=False), get_presentation_outline(${target}, include_context=True) and read_feedback(${target}). Read the returned full brief; inspect relevant brief_files attachments and design-reference source files with file tools. Report inaccessible or missing sources. Read get_slide_questions for pending decisions and use ask_slide_question for missing slide context. Follow the quickstart, preserve my notes and address released feedback. Use concise text and useful visuals.`:`Help me add a design. Call get_working_context() and read_design_requests(). Inspect my reference using file tools and report if unavailable, then register the design and create_presentation with the chosen design_id and a short brief. For the new deck, read get_working_context(deck_id=..., include_discovery=False) and get_presentation_outline(deck_id=..., include_context=True) before drafting.`;
    const connect=deck?`Loaded hooks attach automatically when you select or work on this deck. Check get_live_review_status(${target}); if hooks need setup, call get_authoring_guide(topic="live_review"), follow native trust/reload, then read get_working_context(${target}, include_discovery=False) again. Use start_live_review only to resume after End review.`:'For the design inbox, call get_authoring_guide(topic="live_review"), follow native hook setup/trust/reload, then start_live_review() and get_live_review_status().';
    const prompt=`${task} ${connect} Compare review_session with this host session before claiming connection. Post messages only through agent reply tools; omit the reply ID for an opening message. Never use human-feedback endpoints. Keep the review open. Workspace: ${location.origin}/${deck?`?deck=${encodeURIComponent(deck.id)}`:''} MCP: ${location.origin}/mcp`;
    try{await navigator.clipboard.writeText(prompt);toast('Prompt copied.');}catch{toast('Copy is unavailable. Ask your agent to open Artifact Studio and call get_working_context.',true);}
  }
  $('copy-start').addEventListener('click',copyAgentPrompt);
  $('copy-agent-prompt').addEventListener('click',copyAgentPrompt);
  $('copy-live-setup').addEventListener('click',async()=>{
    const target=deck?`deck_id="${deck.id}"`:'';
    const connect=deck?`After native reload, read get_working_context(${target}, include_discovery=False) again to attach automatically, then get_live_review_status(${target}). Use start_live_review only to resume an ended review.`:'Then start_live_review() and get_live_review_status() for the design inbox.';
    const prompt=`Set up automatic Artifact Studio feedback. Call get_working_context(${target}${deck?', include_discovery=False':''}) and get_authoring_guide(topic="live_review"). Use app_path and the actual MCP server name with artifact_studio.hook_client configure in your working project. Preserve settings and follow native hook trust/reload requirements. ${connect} Compare review_session with this host session before claiming connection. ${deck?`Read get_presentation_outline(${target}, include_context=True), the returned full brief and read_feedback(${target}). Inspect relevant brief_files attachments and design-reference sources with file tools; report inaccessible or missing sources and use ask_slide_question for missing slide context.`:'Read read_design_requests().'} Keep review open, preserve my notes, address released feedback and visually check changes. Workspace: ${location.origin}/${deck?`?deck=${encodeURIComponent(deck.id)}`:''} MCP: ${location.origin}/mcp`;
    try{await navigator.clipboard.writeText(prompt);toast('Setup prompt copied.');}catch{toast('Copy is unavailable.',true);}
  });
  $('end-review').addEventListener('click',async()=>{if(!deck)return;const selected=deck.id;$('end-review').disabled=true;try{const state=await api(`/api/decks/${selected}/review/disconnect`,{});if(deck?.id===selected){listenerUnverified=false;deck.workflow=state;if(pendingDeck?.id===selected)pendingDeck.workflow=state;renderWorkflow();}toast('Review ended.');}catch(error){toast(error.message,true);}finally{$('end-review').disabled=false;}});
  $('slides').addEventListener('click',event=>{const visibility=event.target.closest('[data-visibility-id]');if(visibility)void setHidden(visibility.dataset.visibilityId);});
  $('prev-slide').addEventListener('click',()=>choose(deck.slides[Math.max(0,deck.slides.findIndex(item=>item.id===selectedId)-1)].id));$('next-slide').addEventListener('click',()=>choose(deck.slides[Math.min(deck.slides.length-1,deck.slides.findIndex(item=>item.id===selectedId)+1)].id));
  $('clear-target').addEventListener('click',()=>currentTarget?.kind==='slide'?animationPreview.seek(null):selectElement(null));$('select-parent').addEventListener('click',()=>selectElement(selectedElement?.parentElement));
  $('target-members').addEventListener('click',async event=>{const button=event.target.closest('[data-remove-target]');if(!button||feedbackSending||elementEditor.isBusy()||!await finishEdits())return;setTarget(groupTargets(targetsOf(currentTarget).filter((_,index)=>index!==Number(button.dataset.removeTarget))));});
  $('notes').addEventListener('input',()=>{noteAutosave.edit(key(),$('notes').value);retainDraft();});$('notes').addEventListener('blur',()=>{void noteAutosave.flush(key());});$('save-notes').addEventListener('click',saveNotes);$('feedback-text').addEventListener('input',event=>{waitingForAgent.delete(chatKey());if(!event.isComposing)captureAgentShortcut();retainDraft();updateComposer();});
  $('feedback-text').addEventListener('compositionend',()=>{captureAgentShortcut();retainDraft();updateComposer();});
  /** Send chat messages with Enter while preserving multiline and composition input. */
  function bindMessageEnter(inputId,buttonId,send){$(inputId).addEventListener('keydown',event=>{if(event.key!=='Enter'||event.shiftKey||event.altKey||event.isComposing||event.keyCode===229)return;event.preventDefault();if(!event.repeat&&!$(buttonId).disabled)send();});}
  iconButton($('reference-slides'),'favoriteSlides','Reference favorite slides');
  if(!nativeChat)window.ChatReferences.register({inputId:'feedback-text',key,attach:files=>chatComposer.add(files)});
  if(nativeChat)window.StudioChatMentions.create($('feedback-text'),()=>conversationChannel==='shared'?conversation?.contacts||[]:[]);
  const askAgentButton=$('chat-ask-agent');
  iconButton(askAgentButton,'robot','Ask your agent');
  function captureAgentShortcut(submitting=false){
    if(draftUncertain())return;
    if(nativeChat&&conversationChannel==='shared'&&ownChatAgent()&&nativeConversation.takeAgentShortcut($('feedback-text'),submitting)){
      renderRecipient(ownChatAgent().id);nativeConversation.setAgentToggle(askAgentButton,true,ownChatAgent());
    }
  }
  askAgentButton.addEventListener('click',()=>{
    if(draftUncertain())return;
    const selected=$('chat-recipient').value===ownChatAgent()?.id?'':ownChatAgent()?.id||'';
    renderRecipient(selected);nativeConversation.setAgentToggle(askAgentButton,!!selected,ownChatAgent());
    chatComposer.error();retainDraft();updateComposer();$('feedback-text').focus();
  });
  $('chat-recipient').addEventListener('change',()=>{if(feedbackDraft())delete feedbackDraft().agent_generation;nativeConversation.setAgentToggle(askAgentButton,$('chat-recipient').value===ownChatAgent()?.id,ownChatAgent());chatComposer.error();retainDraft();updateComposer();});
  for(const channel of chatChannels){
    const tab=$('chat-tab-'+channel);
    tab.addEventListener('click',()=>{
      if(channel===conversationChannel&&!$('next-unread-chat').hidden){void jumpToUnread();return;}
      void selectChatChannel(channel).catch(error=>toast(error.message,true));
    });
    tab.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();
      const next=event.key==='Home'?'shared':event.key==='End'?'private':channel==='shared'?'private':'shared';
      void selectChatChannel(next).catch(error=>toast(error.message,true));
      $('chat-tab-'+conversationChannel).focus();
    });
  }
  /** Fetch older history as needed, then reveal a message even inside a collapsed thread. */
  async function revealChatMessage({channel,slideId=selectedId,eventId,cursor}){
    const id = deck?.id, current = selectedId;
    if(channel&&!await selectChatChannel(channel))return false;
    const active=()=>id===deck?.id&&(!channel||conversationChannel===channel);
    if(!active()||current!==selectedId)return false;
    const matches=message=>cursor?message.cursor===cursor:message.id===-eventId;
    while(channel&&conversation?.messages.length&&!conversation.messages.some(matches)){
      const before=conversation.messages[0].cursor;
      const older=await scopedChat.history(id,{channel,before});
      if(!active()||current!==selectedId||!conversation)return false;
      if(!older.length||older[0].cursor>=before)break;
      if(conversation.messages[0]?.cursor===before)conversation.messages.unshift(...older);
    }
    if(cursor){
      const target=conversation?.messages.find(matches);
      if(!target){toast('This message is no longer available.',true);return false;}
      eventId=-target.id;
    }
    if(slideId!==selectedId&&!await choose(slideId))return false;
    if(sorter.isOpen()&&!await sorter.edit())return false;
    if(!active()||slideId!==selectedId)return false;
    renderComments(slide());
    workspacePanels.openChat();
    const row=$('feedback-list').querySelector(`[data-comment-id="${eventId}"]`);
    if(!row){toast('This comment is no longer available.',true);return false;}
    const replies=row.closest('.chat-replies');
    if(replies)replies.open=true;
    row.tabIndex=-1;
    row.focus({preventScroll:true});
    row.scrollIntoView({block:'center'});
    renderChatTabs();
    return true;
  }
  async function openWorkComment(work){
    try{await revealChatMessage({channel:work.channel,eventId:work.event_id});}
    catch(error){toast(error.message,true);}
  }
  async function jumpToUnread(){
    if(!deck||feedbackSending||switchingDeck)return;
    const channel=conversationChannel,target=unreadSlides(channel)[0];
    if(!target)return;
    try{await revealChatMessage({channel,slideId:target.id,cursor:target.cursor});}
    catch(error){toast(error.message,true);}
  }
  $('next-unread-chat').addEventListener('click',jumpToUnread);
  $('unread-mentions').addEventListener('click',async()=>{
    const mention=unreadMentions[0],id=deck?.id;if(!mention||!id)return;
    try{
      const slideId=mention.target?.slide_id||deck.slides[0]?.id;
      if(!await revealChatMessage({channel:'shared',slideId,eventId:-mention.id}))return;
      await scopedChat.readMention(id,mention.id);await refreshConversation(id);
    }catch(error){toast(error.message,true);}
  });
  iconButton($('copy-conversation'),'copy','Copy conversation',false);
  $('copy-conversation').addEventListener('click',()=>{
    const id=deck?.id,slideId=selectedId,channel=conversationChannel;
    if(!id||!slide())return;
    const item=slide(),messages=currentComments(item).map(message=>({...message,copyTarget:message.target?.label||'',copySummary:message.edit_summary||window.ElementProperties.summary(message.edit_intent)}));
    void window.StudioChatCopy.copy({messages,title:deck.title+' · '+item.title,clipboard:navigator.clipboard,
      current:()=>{try{window.ArtifactSession?.assertActive();return deck?.id===id&&selectedId===slideId&&conversationChannel===channel;}catch{return false;}},notify:toast});
  });
  $('reference-slides').addEventListener('click',()=>{const context=key();void window.FavoriteSlides.open({attach:files=>context===key()&&chatComposer.add(files)});});
  void window.FavoriteSlides.refresh().catch(error=>toast(error.message,true));
  bindMessageEnter('feedback-text','send-feedback',()=>$('feedback-form').requestSubmit());
  $('review-draft-slide').addEventListener('click',async()=>{
    if(reviewingDraft||feedbackSending||voice?.isActive()||recoveryState().uncertain||!await finishEdits())return;
    retainDraft();
    const context=chatKey(),originalDeck=deck.id,requestId=feedbackDraft()?.request_id;
    reviewingDraft=true;updateComposer();
    try{
      // Fetch a fresh snapshot: a conflict may precede the background refresh.
      const result=await readDeck(originalDeck);
      if(context!==chatKey()||deck.id!==originalDeck||switchingDeck)return;
      if(collaborationChat&&!await refreshConversation(originalDeck)){
        if(context===chatKey())toast('The slide changed while reviewing. Review the current slide again.');
        return;
      }
      if(context!==chatKey()||deck.id!==originalDeck||switchingDeck||!result.snapshot)return;
      if(feedbackDraft()?.request_id!==requestId)return;
      const item=result.snapshot.slides.find(item=>item.id===selectedId);
      if(!item)throw Error('This slide is no longer available. Your draft has been kept.');
      retainDraft();deck=result.snapshot;if(collaborationChat)deck.workflow=conversationWorkflow();deckValidator=result.validator;pendingDeck=null;$('update-banner').hidden=true;
      draftRecovery.set(context,{conflict:true,hash:item.content_hash,requestId});
      chatComposer.error();renderRail();render();
    }catch(error){toast(error.message,true);}
    finally{reviewingDraft=false;updateComposer();}
  });
  $('use-draft-version').addEventListener('click',()=>{
    if(feedbackSending||switchingDeck||reviewingDraft||voice?.isActive())return;
    retainDraft();
    const state=recoveryState();
    if(state.uncertain||!state.stale||!state.safe||!state.reviewed)return;
    feedbackDrafts.set(chatKey(),{...state.draft,content_hash:state.item.content_hash,request_id:crypto.randomUUID()});
    draftRecovery.delete(chatKey());persistDrafts();chatComposer.error();updateComposer();$('feedback-text').focus();
  });
  $('feedback-form').addEventListener('submit',async event=>{
    event.preventDefault();
    if(!deck||switchingDeck||!commentAllowed()||feedbackSending||voice.isActive()||(!$('feedback-text').value.trim()&&!chatComposer.hasFiles()&&!voiceFeedback.segments().some(item=>item.message.trim())))return;
    captureAgentShortcut(true);retainDraft();updateComposer();
    if($('send-feedback').disabled)return;
    const submittingKey=chatKey(),expectedMode=deck.workflow?.mode;
    if(!await finishEdits()||!deck||switchingDeck||!commentAllowed()||submittingKey!==chatKey()||feedbackSending||voice.isActive())return;
    retainDraft();
    const button=$('send-feedback'),sendingDeck=deck.id,sendingKey=chatKey(),context=structuredClone(feedbackDraft()),message=$('feedback-text').value;
    waitingForAgent.delete(sendingKey);
    feedbackSending=true;updateComposer();renderVoiceFeedback();$('feedback-text').disabled=true;
    try{
      const files=await chatComposer.payload(sendingKey);
      for(const segment of voiceFeedback.segments(sendingKey).filter(item=>item.message.trim())){
        await postFeedback(`/api/decks/${encodeURIComponent(sendingDeck)}/slides/${encodeURIComponent(segment.slide_id)}/feedback`,{message:segment.message,ask_agent:context.ask_agent,agent_id:context.agent_id,agent_generation:context.agent_generation,content_hash:segment.content_hash,target:segment.target,design_option_id:segment.design_option_id,element_option_id:segment.element_option_id,element_context_hash:segment.element_context_hash,request_id:segment.request_id},expectedMode);
        voiceFeedback.acknowledge(segment.request_id,sendingKey);
      }
      if(message.trim()||files.length)await postFeedback(`/api/decks/${encodeURIComponent(sendingDeck)}/slides/${encodeURIComponent(context.slide_id)}/feedback`,{message,...(files.length?{files}:{}),ask_agent:context.ask_agent,agent_id:context.agent_id,agent_generation:context.agent_generation,content_hash:context.content_hash,target:context.target,design_option_id:context.design_option_id,element_option_id:context.element_option_id,element_context_hash:context.element_context_hash,request_id:context.request_id},expectedMode);
      chatComposer.clear(sendingKey);voiceFeedback.clear(sendingKey);feedbackDrafts.delete(sendingKey);draftRecovery.delete(sendingKey);draftStore.persist();
      if(chatKey()===sendingKey){$('feedback-text').value='';renderRecipient('');nativeConversation.setAgentToggle(askAgentButton,false,ownChatAgent());setTarget(null);renderVoiceFeedback();}
      if(!collaborationChat)await refresh();
      toast(collaborationChat&&conversationChannel==='shared'?'Message sent.':deck.workflow?.agent_waiting?'Sent to agent.':'Saved for agent.');
    }catch(error){
      if(error.status===409&&/slide changed|current version|reselect/i.test(error.message))draftRecovery.set(sendingKey,{conflict:true});
      if(error.agentRequired&&conversationChannel==='private'){
        waitingForAgent.add(sendingKey);
        chatComposer.error('',sendingKey);
      }else chatComposer.error(error.message,sendingKey);
    }
    finally{chatComposer.idle(sendingKey);feedbackSending=false;$('feedback-text').disabled=false;renderVoiceFeedback();updateComposer();if(chatKey()===sendingKey&&!document.querySelector('dialog[open]')&&[document.body,button].includes(document.activeElement))$('feedback-text').focus();}
  });

  $('approve-button').addEventListener('click',async()=>{try{await api(`${base()}/approve`,{content_hash:slide().content_hash,approved:!slide().approved});await refresh();}catch(error){toast(error.message,true);await refresh();}});
  $('feedback-list').addEventListener('click',async event=>{if(feedbackSending)return;const button=event.target.closest('[data-event]');if(!button)return;const comment=currentComments(slide()).find(item=>item.event_id===Number(button.dataset.event));if(!comment?.target)return;if(comment.slide_id!==selectedId||(comment.scoped&&!comment.content_hash)||(comment.content_hash&&comment.content_hash!==slide().content_hash)){toast(`${comment.scoped&&!comment.content_hash?'The original version is unavailable':'This comment targets an earlier version'}: ${comment.target.quote||comment.target.label}`);return;}if(elementEditor.isBusy()||!await finishEdits())return;
    if(comment.target.step!=null&&!animationPreview.seek(comment.target.step,{notify:false,anchor:comment.target})){
      toast('This animation step is unavailable.',true);return;
    }
    if(comment.target.step==null&&animationPreview.currentStep()!==null)animationPreview.seek(null,{notify:false});
    if(draftUncertain())return;
    const drawerClosed=workspacePanels.closeChatDrawer();
    if(drawerClosed&&($('feedback-text').value.trim()||chatComposer.hasFiles()||voiceFeedback.segments().length)){
      // Inspect a reference without rebinding the draft to another element or revision.
      currentTarget=inspectedTarget=structuredClone(comment.target);
      restoreSelection(comment);
    }else setTarget(structuredClone(comment.target),{retarget:true,focus:!drawerClosed});
    if(drawerClosed){
      const target=selectedElements[0]||$('preview');
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    if(selectedElements.length!==targetsOf(currentTarget).length)toast('Some original objects are no longer present. Their context is retained.');});
  $('load-update').addEventListener('click',async()=>{if(!pendingDeck||!await finishEdits())return;const update=pendingDeck;await voice.stop();retainDraft();const draft=feedbackDraft();if(draft&&draft.target){toast('Draft kept on its original version. Select an element again to retarget it.');}deck=update;pendingDeck=null;$('update-banner').hidden=true;if(!slide())selectedId=deck.slides[0].id;renderRail();render();void markOpened();});
  $('deck-picker').addEventListener('change',async event=>{retainDraft();try{await start(event.target.value);}catch(error){if(deck)$('deck-picker').value=deck.id;toast(error.message,true);}finally{deckPicker?.sync();if(!$('deck-switcher').disabled&&[document.body,$('deck-switcher')].includes(document.activeElement))$('deck-switcher').focus({preventScroll:true});}});
  $('send-batch').addEventListener('click',async()=>{try{if(collaborationChat)await collaborationChat.release(deck.id,conversationChannel);else deck.workflow=await api('/api/decks/'+deck.id+'/send-batch',{});renderWorkflow();await refresh();toast('Queued comments sent.');}catch(error){toast(error.message,true);}});
  $('send-legacy-batch').addEventListener('click',async()=>{
    if(!nativeChat||sharedEditor||!deck)return;
    const id=deck.id;
    try{
      const state=await api('/api/decks/'+encodeURIComponent(id)+'/send-batch',{});
      if(deck?.id!==id)return;
      legacyWorkflow=state;renderWorkflow();await refresh();toast('Earlier review comments sent.');
    }catch(error){toast(error.message,true);}
  });
  const attachmentFiles={design:[],brief:[]};
  const designReferences=window.SlideDesignReferences.create({api,button:iconButton});
  $('selected-design-references').addEventListener('click',()=>{const selected=document.querySelector('input[name="design"]:checked');if(selected)void designReferences.open(selected.value,selected.closest('.design-card')?.querySelector('strong')?.textContent);});
  $('deck-design-references').addEventListener('click',()=>{if(deck?.design_id)void designReferences.open(deck.design_id,deck.design_id);else toast('Select a presentation with a design first.',true);});
  let designSignature='',inboxSignature='',designTimer=null,designRequestId=null,designEpoch=0,designPolling=false;
  /** Refresh the library without resetting the user's selected brand or draft message. */
  async function loadDesigns(reset=false,epoch=designEpoch){const [designs,preferences]=await Promise.all([api('/api/designs'),api('/api/preferences')]);if(epoch!==designEpoch)return;$('selected-design-references').disabled=!designs.length;$('selected-design-references').hidden=sharedEditor&&!designs.length;document.querySelector('.design-fieldset').hidden=sharedEditor&&!designs.length;const defaultId=preferences.default_design_id;const signature=JSON.stringify([designs,defaultId]);if(!reset&&signature===designSignature)return;const selected=reset?defaultId:document.querySelector('input[name="design"]:checked')?.value||defaultId;designSignature=signature;designs.sort((a,b)=>(a.id===defaultId?-1:b.id===defaultId?1:a.name.localeCompare(b.name)));$('design-options').innerHTML=designs.length?designs.map(design=>`<label class="design-card"><input type="radio" name="design" value="${escape(design.id)}" ${design.id===selected?'checked':''} required><span class="design-preview"><iframe title="${escape(design.name)} design example" src="${escape(studioPath(`/api/designs/${encodeURIComponent(design.id)}/preview`))}" tabindex="-1" sandbox></iframe></span><strong title="${escape(design.description)}">${escape(design.name)}</strong></label>`).join(''):'<p class="library-help">Send a PowerPoint, image or link below to add a design.</p>';if(!document.querySelector('input[name="design"]:checked'))document.querySelector('input[name="design"]')?.click();}
  /** Display durable agent replies and attachment links beside the design choices. */
  async function loadDesignChat(){const epoch=designEpoch,inbox=await api('/api/design-requests');if(epoch!==designEpoch)return;$('design-availability').textContent=inbox.agent_waiting?'Available':'Unavailable';$('design-availability').setAttribute('aria-label',inbox.agent_waiting?'Agent available':'Agent unavailable');$('design-availability').classList.toggle('available',inbox.agent_waiting);const signature=JSON.stringify(inbox.messages);if(signature!==inboxSignature){inboxSignature=signature;const list=$('design-messages');const atBottom=list.scrollHeight-list.scrollTop-list.clientHeight<35;list.innerHTML=inbox.messages.map(item=>`<article class="design-message ${item.author}"><div class="design-message-header">${chatAvatar(item.author,!!item.reply_to)}</div><p>${escape(item.message)}</p>${item.files.map((file,index)=>`<a class="file-chip" href="/api/design-requests/${item.event_id}/files/${index}" download>${svg('attach')}${escape(file.name)}</a>`).join('')}${item.author==='user'?`<span class="request-status">${({queued:'Queued',working:'Working',needs_input:'Needs your input',ready:'Ready'})[item.status]}</span>`:''}${item.design_id&&item.author==='agent'?`<button class="use-design" type="button" data-use-design="${escape(item.design_id)}">${svg('check')}Use this design</button>`:''}</article>`).join('');if(atBottom)list.scrollTop=list.scrollHeight;}await loadDesigns(false,epoch);}
  /** Render removable files identically for brief and design references. */
  function renderFiles(kind){$(kind+'-files').innerHTML=attachmentFiles[kind].map((file,index)=>`<span class="file-chip">${svg('attach')}${escape(file.name)}<button type="button" data-remove-file="${index}" aria-label="Remove ${escape(file.name)}" title="Remove ${escape(file.name)}">${svg('close')}</button></span>`).join('');}
  /** Encode selected local references for the shared attachment API. */
  function readFiles(files){return Promise.all(files.map(file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve({name:file.name,data_base64:String(reader.result).split(',')[1]});reader.onerror=()=>reject(new Error('Could not read '+file.name));reader.readAsDataURL(file);})) );}
  function toggleDesignChat(open){$('design-chat').hidden=!open;$('toggle-design-chat').setAttribute('aria-expanded',String(open));iconButton($('toggle-design-chat'),open?'close':'plus',open?'Close design chat':'Add a design',false);if(open)$('design-message').focus();}
  $('toggle-design-chat').addEventListener('click',()=>toggleDesignChat($('design-chat').hidden));
  $('new-button').addEventListener('click',async()=>{try{if(!await finishEdits())return;await loadDesigns(true);if(!sharedEditor)await loadDesignChat();$('create-error').textContent='';toggleDesignChat(false);$('new-dialog').showModal();$('new-title').focus();if(!sharedEditor){clearInterval(designTimer);designTimer=setInterval(pollDesignChat,2000);}}catch(error){toast(error.message,true);}});
  async function pollDesignChat(){if(!$('new-dialog').open||document.hidden||designPolling)return;designPolling=true;try{await loadDesignChat();}catch(error){if($('new-dialog').open)$('design-error').textContent=error.message;}finally{designPolling=false;}}
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)void pollDesignChat();});
  $('new-dialog').addEventListener('close',()=>{clearInterval(designTimer);designTimer=null;designEpoch++;designSignature='';$('design-options').replaceChildren();});
  for(const kind of ['design','brief']){
    $('attach-'+kind).addEventListener('click',()=>$(kind+'-file-input').click());
    $(kind+'-file-input').addEventListener('change',()=>{const input=$(kind+'-file-input'),incoming=[...input.files],files=[...attachmentFiles[kind],...incoming];if(files.length>5||files.some(file=>file.size>25000000)||files.reduce((sum,file)=>sum+file.size,0)>50000000){$(kind+'-error').textContent='Up to 5 files, 25 MB each and 50 MB total.';}else{attachmentFiles[kind]=files;if(kind==='design')designRequestId=null;renderFiles(kind);$(kind+'-error').textContent='';}input.value='';});
    $(kind+'-files').addEventListener('click',event=>{const button=event.target.closest('[data-remove-file]');if(button){attachmentFiles[kind].splice(Number(button.dataset.removeFile),1);if(kind==='design')designRequestId=null;renderFiles(kind);$(kind+'-error').textContent='';}});
  }
  $('design-message').addEventListener('input',()=>{designRequestId=null;});
  bindMessageEnter('design-message','send-design',()=>$('send-design').click());
  $('design-messages').addEventListener('click',event=>{const button=event.target.closest('[data-use-design]');if(button){const input=[...document.querySelectorAll('input[name="design"]')].find(item=>item.value===button.dataset.useDesign);if(input){input.checked=true;$('new-title').focus();}}});
  $('send-design').addEventListener('click',async()=>{const message=$('design-message').value.trim();if(!message&&!attachmentFiles.design.length){$('design-message').focus();return;}const button=$('send-design');button.disabled=true;$('design-message').disabled=true;$('attach-design').disabled=true;$('design-error').textContent='';designRequestId??=crypto.randomUUID();try{const files=await readFiles(attachmentFiles.design);await api('/api/design-requests',{message,files,request_id:designRequestId});$('design-message').value='';attachmentFiles.design=[];designRequestId=null;renderFiles('design');await loadDesignChat();$('design-messages').scrollTop=$('design-messages').scrollHeight;}catch(error){$('design-error').textContent=error.message;}finally{button.disabled=false;$('design-message').disabled=false;$('attach-design').disabled=false;if($('new-dialog').open&&[document.body,button,$('new-dialog')].includes(document.activeElement))$('design-message').focus();}});
  $('close-new').addEventListener('click',()=>$('new-dialog').close());
  $('new-dialog').addEventListener('close',()=>{
    if(!openingFromLibrary)return;
    const url=new URL(studioHome,location.href);
    if(creationProject)url.searchParams.set('project',creationProject);
    location.replace(url.href);
  });
  $('new-form').addEventListener('submit',async event=>{event.preventDefault();await voice.stop();const button=$('create-button');button.disabled=true;try{const title=$('new-title').value.trim(),brief=$('new-brief').value.trim();if(!brief){$('new-brief').focus();throw new Error('Add a brief.');}const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());const slug=title.normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)||'presentation';const created=await api('/api/decks',{deck_id:date+'-'+slug,title,brief,files:await readFiles(attachmentFiles.brief),design_id:new FormData($('new-form')).get('design')||'',project_id:(openingFromLibrary?creationProject:deck?.project_id)||'legacy-presentations'});openingFromLibrary=false;if(nativeChat){await start(created.id);}else{retainDraft();const option=new Option(created.title,created.id);$('deck-picker').append(option);$('deck-picker').value=created.id;const createdDeck=await api('/api/decks/'+created.id);clearHistoryForDeck(created.id);deckValidator=null;deck=createdDeck;selectedId=deck.slides[0].id;pendingDeck=null;$('update-banner').hidden=true;renderRail();render();}$('new-dialog').close();$('new-form').reset();attachmentFiles.brief=[];renderFiles('brief');$('brief-error').textContent='';toast('Presentation created.');}catch(error){$('create-error').textContent=error.message;}finally{button.disabled=false;}});
  $('connect-button').addEventListener('click',async()=>{$('mcp-url').value='';$('copy-url').disabled=true;$('copy-agent-prompt').disabled=true;$('connect-dialog').showModal();try{const session=await window.ArtifactSession.get();$('mcp-url').value=session.mcp_url;$('copy-url').disabled=false;$('copy-agent-prompt').disabled=false;}catch(error){$('connect-dialog').querySelector('[data-session-identity]').textContent=error.message;}});$('close-connect').addEventListener('click',()=>$('connect-dialog').close());$('copy-url').addEventListener('click',async()=>{try{await navigator.clipboard.writeText($('mcp-url').value);toast('URL copied.');}catch{$('mcp-url').select();}});
  new ResizeObserver(()=>{if(sorter.isOpen())return;if(selectedElement){elementEditor.reflow();elementEditor.sync();}else renderSelection();if(hoverElement)placeBox($('hover-box'),hoverElement);}).observe($('preview'));
  window.addEventListener('beforeunload',event=>{const dictating=voice?.isActive();void voice?.stop();retainDraft();void noteAutosave.flushAll();if(dictating||instructionsDraft!==null||learnedDraft!==null||chatComposer.hasDrafts()||slideQuestions.hasDrafts()||designReferences.hasDrafts()||elementEditor.isEditing()||groupEditor.state().dirty||groupEditor.state().busy||$('new-title').value.trim()||$('new-brief').value.trim()||$('design-message').value.trim()||attachmentFiles.design.length||attachmentFiles.brief.length||[...feedbackDrafts.values()].some(draft=>draft.feedback.trim()||draft.voice_segments?.length)||noteAutosave.failed()||!draftsAvailable&&[...drafts.values()].some(draft=>draft.notes!==undefined)){event.preventDefault();event.returnValue='';}});
  document.addEventListener('keydown',event=>{if(!deck||document.querySelector('dialog[open]')||event.defaultPrevented||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||event.target.closest('textarea,input,select,dialog,#element-tools,#slide-menu,#object-panel,#element-align-menu'))return;if(event.key==='ArrowLeft'){event.preventDefault();$('prev-slide').click();}if(event.key==='ArrowRight'){event.preventDefault();$('next-slide').click();}if(event.key==='Escape'){event.preventDefault();if(groupEditor.state().dirty||groupEditor.state().canRedo||groupEditor.state().sent)groupEditor.cancel();else if(elementEditor.isEditing())elementEditor.cancel();else void selectElement(null,false);}});
  /** Clear stale slide content when the last selector entry is removed. */
  function clearHistoryForDeck(nextId){if((deck?.id||null)!==nextId){slideOrder.resetHistory();slideActions.clearUndo();}}
  function renderEmpty(){$('static-fallback-warning').hidden=true;deliveryReview.sync(null);presentationWarmup.update(null);void structureReview.sync(null,false);deckValidator=null;conversation=null;conversationDeck='';conversationRead++;legacyWorkflow=null;$('chat-tabs').hidden=true;$('chat-ask-agent').hidden=true;nativeConversation.setAgentToggle($('chat-ask-agent'),false,null);$('send-legacy-batch').hidden=true;unreadMentions=[];$('unread-mentions').hidden=true;slideDesignOptions?.reset();elementAlternatives?.reset();clearHistoryForDeck(null);void voice?.stop();sorter.reset();cancelMainPreview();previewLoader.cancel($('preview'));clearTimeout(previewStatusTimer);$('preview-status').hidden=true;animationPreview.reset();elementEditor.select(null);watchDeck(null);document.querySelector('.preview-wrap').classList.remove('has-unseen-changes');$('deck-picker').selectedIndex=-1;deck=null;selectedId=null;pendingDeck=null;currentTarget=null;selectedElement=null;selectedElements=[];$('group-selection-boxes').replaceChildren();$('selection-box').hidden=true;$('target-members').replaceChildren();$('target-members').hidden=true;$('voice-feedback-segments').replaceChildren();delete $('voice-feedback-segments').dataset.signature;$('voice-feedback-segments').hidden=true;hoverElement=null;previewKey='';railSignature='';railPreviews.reset();noteBaseline='';document.querySelector('.workspace').classList.add('is-empty');$('slides').replaceChildren();slideSections.sync(null);$('chat-question-status').hidden=true;$('progress-text').replaceChildren();$('progress-text').removeAttribute('aria-label');$('progress-text').removeAttribute('title');$('progress-bar').style.width='0%';$('preview').onload=null;$('preview').dataset.loadToken='';$('preview').srcdoc='';$('notes').value='';$('notes').disabled=true;$('feedback-text').value='';$('update-banner').hidden=true;$('slide-title').textContent=$('deck-picker').options.length?'Choose a presentation':'No presentations';$('slide-eyebrow').textContent=$('deck-picker').options.length?'':'Create a presentation to begin.';$('present-link').removeAttribute('href');$('present-link').setAttribute('aria-disabled','true');$('present-link').tabIndex=-1;for(const id of ['approve-button','prev-slide','next-slide'])$(id).disabled=true;slideActions.update();updateComposer();document.title='Artifact Studio';if(!openingFromLibrary)history.replaceState(null,'',studioHome);}
  /** Rebuild the selector while keeping a requested or still-visible presentation selected. */
  async function start(preferred=null,{acknowledge=true}={}){if(slideActions.isBusy()||slideSections?.isBusy()||slideDesignOptions?.isBusy()||elementAlternatives?.isBusy())throw new Error('Wait for the slide action to finish.');if(!await finishEdits())throw new Error('Finish or cancel the text edit.');await voice?.stop();retainDraft();if(deck)void noteAutosave.flushAll(deck.id+'/');switchingDeck=true;updateComposer();try{deploymentMode=(await window.ArtifactSession.get()).mode;const items=await api('/api/decks');$('deck-picker').innerHTML=items.map(item=>`<option value="${escape(item.id)}">${escape(item.title)}</option>`).join('');if(!deck)$('deck-picker').selectedIndex=-1;if(openingFromLibrary&&!preferred){renderEmpty();return;}const requested=preferred||deck?.id||new URLSearchParams(location.search).get('deck');if(sharedEditor&&requested&&!items.some(item=>item.id===requested)){location.replace(studioHome);return;}if(!items.length){renderEmpty();return;}const id=items.some(item=>item.id===requested)?requested:items[0].id;let loaded,notesRevision;do{notesRevision=noteAutosave.revision;loaded=await readDeck(id);}while(notesRevision!==noteAutosave.revision);if(!loaded.snapshot)throw new Error('Presentation unavailable.');deckValidator=loaded.validator;$('deck-picker').value=id;clearHistoryForDeck(id);deck=loaded.snapshot;listenerUnverified=false;void structureReview.sync(null,false);legacyWorkflow=nativeChat&&!sharedEditor?deck.workflow:null;conversation=null;conversationDeck='';conversationChannel='shared';unreadMentions=[];$('unread-mentions').hidden=true;selectedId=deck.slides.some(item=>item.id===decodeURIComponent(location.hash.slice(1)))?decodeURIComponent(location.hash.slice(1)):deck.slides[0].id;pendingDeck=null;$('update-banner').hidden=true;renderRail();render();for(const item of deck.slides){const name=`${deck.id}/${item.id}`,draft=drafts.get(name);if(draft?.notes!==undefined&&!noteAutosave.state(name))noteAutosave.observe(name,item.notes,draft,item.notes_revision);}if(collaborationChat||window.StudioInvitation?.available)void refreshConversation(id).catch(()=>{});if(acknowledge&&!sorter.isOpen())void markOpened();}finally{switchingDeck=false;updateComposer();syncPresentationLink();}}
  const presentationActions=window.SlidePresentations.init({api,toast,escape,currentDeck:()=>deck,retainDraft,reload:start,forget:id=>{$('deck-picker').querySelector(`option[value="${CSS.escape(id)}"]`)?.remove();if(deck?.id===id)renderEmpty();},recover:item=>{if(![...$('deck-picker').options].some(option=>option.value===item.id))$('deck-picker').add(new Option(item.title,item.id));if(!deck)renderEmpty();}});
  deckPicker=window.SlideDeckPicker.create({select:$('deck-picker'),button:$('deck-switcher'),panel:$('deck-menu'),list:$('deck-menu-options'),createButton:$('new-presentation-option'),onCreate:()=>$('new-button').click(),onOpen:()=>animationPreview.stop(),blocked:()=>feedbackSending||switchingDeck||visibilityBusy||slideActions.isBusy()||presentationActions.isBusy()});
  libraryControls=window.SlideLibraries.init({api,toast,escape,currentDeck:()=>deck,beforeSaveWorkspace:async()=>{if(!await finishEdits())return false;retainDraft();if(!await noteAutosave.flushAll(deck?deck.id+'/':''))throw new Error('Save pending notes before creating a workspace archive.');return true;},onNotesError:async()=>{
    const name=noteAutosave.firstFailed();if(!name)return;
    const [deckId,id]=name.split('/');if(deck?.id!==deckId)await start(deckId);
    if(!deck?.slides.some(item=>item.id===id)){$('deleted-slides').click();toast('Restore the slide to recover its unsaved notes.');return;}
    if(await choose(id)){$('notes-panel').open=true;$('notes').scrollIntoView({block:'center'});$('notes').focus();}
  }});
  let instructionsBaseline='',instructionsDraft=null,learnedBaseline='',learnedDraft=null,instructionsSaving=false,rulesEditor=null,rulesEditorPromise=null,learnedEditor=null,learnedEditorPromise=null;
  function getRulesEditor(){
    if(!rulesEditorPromise)rulesEditorPromise=window.SlideRulesEditor.create($('authoring-instructions'),{onChange:()=>{instructionsDraft=rulesEditor.getMarkdown();}}).then(editor=>{rulesEditor=editor;return editor;}).catch(error=>{rulesEditorPromise=null;throw error;});
    return rulesEditorPromise;
  }
  function getLearnedEditor(){
    if(!learnedEditorPromise)learnedEditorPromise=window.SlideRulesEditor.create($('learned-rules'),{label:'Learned preferences',onChange:()=>{learnedDraft=learnedEditor.getMarkdown();}}).then(editor=>{learnedEditor=editor;return editor;}).catch(error=>{learnedEditorPromise=null;throw error;});
    return learnedEditorPromise;
  }
  async function loadInstructionEditors(saved){
    const [editor,learned]=await Promise.all([getRulesEditor(),getLearnedEditor()]);
    if(instructionsDraft===null)instructionsBaseline=saved.expected_hash;
    if(learnedDraft===null)learnedBaseline=saved.learned_preferences_hash;
    editor.setMarkdown(instructionsDraft??saved.markdown);
    learned.setMarkdown(learnedDraft??saved.learned_preferences);
  }
  $('instructions-button').addEventListener('click',async()=>{
    if(instructionsSaving)return;
    $('instructions-button').disabled=true;$('instructions-button').setAttribute('aria-busy','true');
    try{await loadInstructionEditors(await api('/api/instructions'));$('instructions-error').textContent='';$('instructions-dialog').showModal();}
    catch(error){toast(error.message,true);}
    finally{$('instructions-button').disabled=false;$('instructions-button').removeAttribute('aria-busy');}
  });
  function setInstructionsBusy(value){instructionsSaving=value;rulesEditor?.enable(!value);learnedEditor?.enable(!value);for(const id of ['save-instructions','close-instructions','reload-instructions','instructions-button'])$(id).disabled=value;}
  $('close-instructions').addEventListener('click',()=>$('instructions-dialog').close());
  $('reload-instructions').addEventListener('click',async()=>{if(instructionsSaving)return;setInstructionsBusy(true);try{const saved=await api('/api/instructions');instructionsDraft=null;learnedDraft=null;await loadInstructionEditors(saved);$('instructions-error').textContent='';}catch(error){$('instructions-error').textContent=error.message;}finally{setInstructionsBusy(false);}});
  $('instructions-form').addEventListener('submit',async event=>{
    event.preventDefault();if(instructionsSaving)return;
    const [editor,learned]=await Promise.all([getRulesEditor(),getLearnedEditor()]);if(instructionsSaving)return;const markdown=editor.getMarkdown(),preferences=learned.getMarkdown();
    if(markdown.length>20000||preferences.length>20000){$('instructions-error').textContent='Keep each document under 20,000 characters.';return;}
    setInstructionsBusy(true);
    try{const saved=await api('/api/instructions',{markdown,expected_hash:instructionsBaseline,learned_preferences:{markdown:preferences,expected_hash:learnedBaseline}});instructionsBaseline=saved.expected_hash;learnedBaseline=saved.learned_preferences_hash;instructionsDraft=null;learnedDraft=null;$('instructions-dialog').close();toast('Instructions saved.');await refresh();}
    catch(error){$('instructions-error').textContent=error.message;}
    finally{setInstructionsBusy(false);}
  });
  workspaceMenu=window.SlideWorkspaceMenu.create({doc:document,view:window,projects:projectFiles,present:fromBeginning=>presentationLauncher.start({fromBeginning}),blocked:()=>presentationLauncher.isOpen()||elementEditor.isEditing()||elementEditor.isBusy()||groupEditor.state().dirty||groupEditor.state().busy||feedbackSending||switchingDeck||visibilityBusy||slideActions.isBusy()||presentationActions.isBusy()});
  if(!sharedEditor)api('/api/instructions').then(()=>$('instructions-button').hidden=false).catch(()=>{});
  const offlineButton=$('offline-save'),offlineSignout=$('offline-signout');
  function syncOfflineSave(){
    offlineButton.disabled=!deck||switchingDeck||offlineSaving;
    const saved = new URL('/web/offline.html', location.origin);
    if (deck) {
      const selection = new URLSearchParams({deck: deck.id});
      if (slide()) selection.set('slide', selectedId);
      saved.hash = selection.toString();
    }
    $('offline-open').href = saved.href;
  }
  window.ArtifactSession.get().then(async session=>{
    await OfflineClient.bind(session.cache_scope);
    if(session.cache_scope&&'serviceWorker' in navigator){offlineButton.hidden=false;offlineSignout.hidden=false;$('offline-open').hidden=false;}
  }).catch(()=>{});
  offlineButton.addEventListener('click',async()=>{
    if(!deck||switchingDeck||offlineSaving)return;
    offlineSaving=true;syncOfflineSave();
    try{await OfflineClient.save(window.ArtifactSession.get({refresh:true}),deck,studioPath('/api/session'),window.ArtifactSession.workspace);toast('Saved on this device. Open Saved presentations from the menu.');}
    catch(error){toast(error.message,true);}finally{offlineSaving=false;syncOfflineSave();}
  });
  offlineSignout.addEventListener('click',async()=>{
    offlineSignout.disabled=true;
    try{await OfflineClient.clear();location.assign('/cdn-cgi/access/logout');}
    catch(error){offlineSignout.disabled=false;toast(error.message,true);}
  });
  start().then(()=>{if(createOnOpen)$('new-button').click();if(new URLSearchParams(location.search).get('settings')==='backup')void libraryControls.open();}).catch(error=>{toast(error.message,true);$('slide-title').textContent='Could not open the presentation.';});if(!sharedEditor)presentationActions.refresh().catch(error=>toast(error.message,true));
})();
