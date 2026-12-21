const {test}=require('node:test');
const assert=require('node:assert/strict');
const {create,replyRecipient}=require('../web/native-conversation.js');

test('a missing agent never submits or redirects a private draft or edit',async()=>{
  const sent=[];
  const chat=create({api:async(path,body)=>{sent.push(body);return {id:sent.length};}});
  const draft={channel:'private',forAgent:true,message:'Private draft',requestId:'private-request',
    contentHash:'artifact-v1',slideContentHash:'slide-v1',slideId:'cover'};
  for(const editIntent of [undefined,{action:'replace_text',values:{text:'New heading'}}]){
    await assert.rejects(chat.send('deck',{...draft,editIntent}),error=>{
      assert.equal(error.agentRequired,true);
      assert.doesNotMatch(error.message,/shared|robot/i);
      return true;
    });
  }
  assert.equal(sent.length,0);
  assert.equal(chat.hasPendingRequest('deck',draft.requestId),false);
  await chat.send('deck',{...draft,assigned:'personal-agent'});
  assert.equal(sent.length,1);
  assert.equal(sent[0].channel,'private');
  assert.equal(sent[0].assigned,'personal-agent');
});

test('a lost acknowledgement retries the exact saved payload after revision and routing changes',async()=>{
  const stored=new Map(),attempts=[];
  let loseResponse=true;
  const chat=create({api:async(path,body)=>{
    attempts.push(structuredClone(body));
    const prior=stored.get(body.request_id);
    if(prior){assert.deepEqual(body,prior.body);return prior.receipt;}
    const receipt={id:stored.size+1};
    stored.set(body.request_id,{body:structuredClone(body),receipt});
    if(loseResponse){loseResponse=false;throw new Error('Response lost after persistence');}
    return receipt;
  }});
  const files=[{name:'brief.txt',data:'ZmljdGlvbmFs'}];
  const target={kind:'element',selector:'#heading',label:'Original heading'};
  const draft={message:'Clarify this heading',requestId:'original-request',contentHash:'artifact-v1',
    slideContentHash:'slide-v1',slideId:'cover',target,files,channel:'shared',assigned:'original-agent',
    forAgent:true,includeSharedContext:true,collaboratorRequestGeneration:4};
  await assert.rejects(chat.send('deck',draft),/Response lost/);
  assert.equal(chat.hasPendingRequest('deck',draft.requestId),true);
  assert.equal(chat.hasPendingRequest('another-deck',draft.requestId),false);
  files[0].data='changed';target.selector='#another-heading';
  const receipt=await chat.send('deck',{...draft,contentHash:'artifact-v2',slideContentHash:'slide-v2',
    assigned:'another-agent',includeSharedContext:false,collaboratorRequestGeneration:5});
  assert.equal(receipt.id,1);
  assert.equal(stored.size,1);
  assert.deepEqual(attempts[1],attempts[0]);
  assert.equal(attempts[0].collaborator_request_generation,4);
  assert.equal(chat.hasPendingRequest('deck',draft.requestId),false);
});

test('a definitive stale rejection ends uncertainty and keeps the error actionable',async()=>{
  let attempt=0;
  const chat=create({api:async()=>{
    if(++attempt===1)throw Object.assign(new Error('Server response uncertain'),{status:503});
    throw Object.assign(new Error('The slide changed. Review the current version first.'),{status:409});
  }});
  const draft={message:'Review',requestId:'uncertain-request',contentHash:'artifact-v1',slideId:'cover',
    slideContentHash:'slide-v1',assigned:'agent',forAgent:true};
  await assert.rejects(chat.send('deck',draft),{status:503});
  assert.equal(chat.hasPendingRequest('deck',draft.requestId),true);
  await assert.rejects(chat.send('deck',draft),error=>error.status===409&&error.stale===true);
  assert.equal(chat.hasPendingRequest('deck',draft.requestId),false);
});

test('unassigned shared discussion remains version independent',async()=>{
  let sent;
  const chat=create({api:async(path,body)=>{sent=body;return{id:1};}});
  await chat.send('deck',{message:'Discuss',requestId:'shared-discussion',slideId:'cover',
    contentHash:'old-artifact',slideContentHash:'old-slide'});
  assert.equal(sent.content_hash,'');
  assert.equal('slide_content_hash' in sent,false);
  assert.equal(sent.assigned,'');
});

test('thread retry keeps its parent and audience after a lost response without sending current anchors',async()=>{
  const attempts=[];
  const chat=create({workspace:()=> 'fictional-workspace',api:async(path,body)=>{
    attempts.push({path,body:structuredClone(body)});
    if(attempts.length===1)throw new Error('Response lost');
    return {id:42};
  }});
  const draft={message:'Keep the original heading',requestId:'reply-1',replyTo:17,
    channel:'shared',assigned:'original-agent',collaboratorRequestGeneration:3};
  await assert.rejects(chat.reply('fictional-deck',draft),/Response lost/);
  assert.deepEqual(await chat.reply('fictional-deck',{...draft,replyTo:18,assigned:'another-agent',
    collaboratorRequestGeneration:4}),{id:42});
  assert.deepEqual(attempts[1],attempts[0]);
  assert.equal(attempts[0].path,'/api/workspaces/fictional-workspace/artifacts/fictional-deck/chat');
  assert.equal(attempts[0].body.reply_to,17);
  assert.equal('content_hash' in attempts[0].body,false);
  assert.equal('target' in attempts[0].body,false);
});

test('thread audience follows current permission and never routes private replies to a collaborator agent',()=>{
  const message={assigned:'agent',author:'person',person:'person'};
  const agent={id:'agent',name:'Design helper',mine:false,collaborator_request_mode:'suggest',collaborator_request_generation:7};
  const info={access:{role:'edit'},agents:[agent]};
  assert.equal(replyRecipient(message,info).assigned,'agent');
  assert.equal(replyRecipient(message,info).collaboratorRequestGeneration,7);
  assert.equal(replyRecipient(message,info,'private').allowed,false);
  info.access.role='comment';
  assert.equal(replyRecipient(message,info).assigned,'');
  assert.equal(replyRecipient(message,info).hint,'Shared conversation');
  info.access.role='edit';agent.mine=true;
  assert.equal(replyRecipient(message,info,'private').allowed,true);
  assert.equal(replyRecipient(message,info,'private').assigned,'');
  agent.mine=false;agent.collaborator_request_mode='off';
  assert.equal(replyRecipient(message,info).assigned,'');
  assert.equal(replyRecipient(message,info,'private').allowed,false);
});

test('step comments stay tied to the reviewed revision and round-trip point coordinates', async()=>{
  const sent=[];
  const chat=create({api:async(path,body)=>{sent.push(body);return {id:sent.length};}});
  const target={kind:'slide',step:0,x:0.2,y:0.75,label:'Slide · Start'};
  await chat.send('deck',{slideId:'cover',message:'Align this',requestId:'review-start',
    contentHash:'artifact-v1',slideContentHash:'slide-v1',target});
  assert.deepEqual(sent[0].target,{...target,slide_id:'cover'});
  assert.equal(sent[0].slide_content_hash,'slide-v1');
  assert.equal(sent[0].content_hash,'artifact-v1');
});
