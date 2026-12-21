/* Wait for portable assets before opening the browser's PDF destination selector. */
(() => {
  'use strict';
  const button=document.getElementById('print'),includeHidden=document.getElementById('print-include-hidden');
  const pages=[...document.querySelectorAll('.print-page')];
  let navigating=false;
  async function ready(){
    const contents=JSON.parse(document.getElementById('interactive-data')?.textContent||'[]');
    await Promise.all(pages.map((page,index)=>contents[index]?window.ArtifactStudioInteractive.mount(page,contents[index],{mode:'print',final:true,reduced_motion:true}).ready:Promise.resolve()));
    await document.fonts.ready;
    await Promise.all([...document.images].map(image=>image.decode().catch(()=>{})));
    document.documentElement.dataset.printReady='true';
    document.getElementById('print-empty').hidden=pages.length>0;
    button.disabled=navigating||!pages.length;
    if(!button.disabled&&!new URLSearchParams(location.search).has('preview'))window.print();
  }
  includeHidden?.addEventListener('change',()=>{
    navigating=true;
    button.disabled=true;
    const url=new URL(location.href);
    url.searchParams.set('preview','1');
    url.searchParams.set('include_hidden',String(includeHidden.checked));
    location.replace(url);
  });
  button.addEventListener('click',()=>window.print());
  void ready();
})();
