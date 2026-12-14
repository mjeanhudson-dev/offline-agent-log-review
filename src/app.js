(() => {
  'use strict';
  const engine = window.ReviewEngine;
  const $ = id => document.getElementById(id);
  const fixture = /*FIXTURE*/;
  const reference = 'f87776d664f9b831e08337a29e1919f6c9fe680a6854d50a6ebfbe6216881f87';
  const entries = [], seen = new Map();
  const slots = [null,null];
  let work, mode = 'review', demo = false, pageSize = 30, toastTimer;
  const add = (parent, tag, text = '', cls = '') => {
    const el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    parent.appendChild(el);
    return el;
  };
  function action(parent, title, handler) {
    const btn = add(parent, 'button', title);
    btn.addEventListener('click', handler);
    return btn;
  }
  function metric(node, label, value) {
    const item = add(node, 'div', '', 'metric');
    add(item, 'span', label);
    add(item, 'b', String(value));
  }
  const MiB=1024*1024;
  function size(n) {
    if(n>=1024*1024*MiB)return (n/(1024*1024*MiB)).toFixed(2)+' TiB';
    if(n>=1024*MiB)return (n/(1024*MiB)).toFixed(2)+' GiB';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n/1024).toFixed(1) + ' KiB';
    return (n/1048576).toFixed(1) + ' MiB';
  }
  function toast(text) {
    clearTimeout(toastTimer);
    $('toast').textContent = text;
    $('toast').hidden = false;
    toastTimer = setTimeout(() => $('toast').hidden = true, 3300);
  }
  function notice(text = '', error = false) {
    $('notice').textContent = text;
    $('notice').classList.toggle('alert', error);
  }
  function save(text, name, mime) {
    const url = URL.createObjectURL(new Blob([text], {type:mime}));
    const link = add(document.body, 'a');
    link.href = url; link.download = name;
    link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  async function copy(text, element) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied. Your keyboard may keep a copy.');
    } catch {
      if (element.select) element.select();
      else {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = window.getSelection();
        selection.removeAllRanges(); selection.addRange(range);
      }
      toast('Text selected. Use your browser’s Copy command.');
    }
  }
  function hashControl(parent, hash) {
    if (!hash) return;
    const code = add(parent, 'code', hash);
    action(parent,'Copy SHA-256',() => copy(hash, code));
  }
  function limitMiB() {
    const option=$('file-limit').value;
    const value=option==='custom'?$('custom-limit').valueAsNumber:Number(option);
    return Number.isInteger(value) && value>=1 && value<=1048576 ? value : 0;
  }
  function limitLabel(n) {
    if(n===1048576)return '1 TiB';
    return n>=1024 && n%1024===0 ? n/1024+' GiB' : n+' MiB';
  }
  function sizeAdvice(bytes) {
    const needed=Math.ceil(bytes/MiB);
    if(needed>1048576)return 'This file exceeds the maximum of 1 TiB.';
    return 'For this file, choose Custom size and enter at least '+needed+' MiB.';
  }
  function setBusy(value) {
    for(const id of ['file-limit','custom-limit','export','tab-review','tab-compare','more','filter'])$(id).disabled=value;
    for(const id of ['files','folder','demo','first','second'])$(id).disabled=value||!limitMiB();
    for(const el of document.querySelectorAll('.index-action'))el.disabled=value;
    if($('retry'))$('retry').disabled=value||!limitMiB();
    $('clear').hidden = !value && !entries.length && !slots.some(Boolean) && !$('expected').value &&
       !$('info0').childNodes.length && !$('info1').childNodes.length;
  }
  function updateLimit(){
    const custom=$('file-limit').value==='custom';
    $('custom-row').hidden=!custom;
    const limit=limitMiB();
    const hint=$('limit-help');
    hint.hidden=!custom && limit===32;
    hint.classList.toggle('error',!limit);
    hint.textContent=!limit?'Enter a whole number from 1 to 1,048,576 MiB.':
      (custom?limitLabel(limit)+' per file. ':'')+
      (limit>32?'Large files are read in chunks. The limit also applies after gzip expansion.':'This limit applies to each file and its expanded size.');
    setBusy(!!work);
  }
  $('file-limit').onchange=updateLimit;
  $('custom-limit').oninput=updateLimit;
  function start() {
    work = new AbortController();
    setBusy(true);
    $('progress-text').textContent='Starting…';
    $('progress').value=0;
    $('progress-box').hidden=false;
    return work.signal;
  }
  function progressFor(signal, label) {
    let last=0;
    return (done,total,phase)=>{
      if(signal.aborted)return;
      const now=performance.now();
      if(done && done!==total && now-last<90)return;
      last=now;
      const percent=total?Math.min(done/total,1):1;
      $('progress').value=percent;
      $('progress-text').textContent=label+' · '+phase+' '+Math.floor(percent*100)+'%';
    };
  }
  function finish(signal) {
    if (work && work.signal === signal) {
      work = undefined;
      setBusy(false);
      $('progress-box').hidden = true;
    }
  }
  function tab(next) {
    mode = next;
    for(const id of ['review','compare']) {
      $('tab-'+id).setAttribute('aria-pressed',String(id===mode));
      $(id).hidden = id!==mode;
    }
  }
  $('tab-review').onclick=()=>tab('review');
  $('tab-compare').onclick=()=>tab('compare');
  const count = fn => entries.filter(fn).length;
  function summary(){
    const totals=engine.labels.map((_,i)=>entries.reduce((n,r)=>n+r.counts[i],0));
    const sum=(a,b)=>totals.slice(a,b).reduce((x,y)=>x+y,0);
    const histories=entries.filter(r=>r.history).map(r=>r.history);
    return {
      schema:'offline-review/1',sample:demo,files:entries.length,
      parsed:count(r=>r.status==='parsed'||r.status==='partial'),partial:count(r=>r.status==='partial'),
      skipped:count(r=>r.status==='skipped'),inventory_only:count(r=>r.status==='inventory'),
      duplicates_included:count(r=>r.duplicate),fingerprinted:count(r=>r.hash),gzip:count(r=>r.gzip),scripts:count(r=>r.script),
      rpc_records:sum(0,11),tool_requests:totals[0],resource_reads:totals[1],prompt_requests:totals[2],
      sampling_or_elicitation:totals[3],discovery:totals[4],a2a_messages:totals[5],a2a_tasks:totals[6],
      session_or_ping:totals[7],other_methods:totals[8],unpaired_results:totals[9],unpaired_errors:totals[10],
      other_json:totals[11],unreadable_lines:totals[12],history_files:histories.length,
      history_unique_per_file:histories.reduce((n,h)=>n+h.unique,0),
      history_normalized_unique_per_file:histories.reduce((n,h)=>n+(h.normalizedUnique ?? h.unique),0),
      history_prefixed_ids:histories.reduce((n,h)=>n+(h.prefixedIds||0),0),
      history_duplicate_rows:histories.reduce((n,h)=>n+h.duplicates,0),
      history_malformed_rows:histories.reduce((n,h)=>n+h.malformed,0),
      execution:'unverified'
    };
  }
  function overview() {
    const hasFiles=entries.length>0;
    $('intro').hidden=hasFiles;
    $('demo').hidden=hasFiles;
    $('drop').classList.toggle('compact',hasFiles);
    $('pick-label').textContent=demo?'Choose my files':hasFiles?'Add files':'Choose files';
    $('total').hidden=$('listing').hidden=!hasFiles;
    $('sample-badge').hidden=!demo;
    $('json').value='';
    if (!hasFiles) return;
    const s=summary();
    $('stats').textContent='';
    for(const [n,t] of [[s.files,'Files'],[s.rpc_records,'RPC records'],[s.duplicates_included,'Duplicates']]){
      const cell=add($('stats'),'div');
      add(cell,'b',n.toLocaleString());
      add(cell,'span',t);
    }
    const list=$('breakdown');
    list.textContent='';
    if(s.rpc_records || s.other_json){
      metric(list,'MCP tool requests',s.tool_requests);
      metric(list,'A2A messages and tasks',s.a2a_messages+s.a2a_tasks);
      metric(list,'Other RPC requests',s.rpc_records-s.tool_requests-s.a2a_messages-s.a2a_tasks-s.unpaired_results-s.unpaired_errors);
      metric(list,'Results and errors',s.unpaired_results+s.unpaired_errors);
      metric(list,'Other JSON records',s.other_json);
    }
    if(s.history_files){
      metric(list,'Distinct work history rows',s.history_unique_per_file);
      metric(list,'Repeated work history rows',s.history_duplicate_rows);
      if(s.history_prefixed_ids){
        metric(list,'Distinct rows ignoring ID markers',s.history_normalized_unique_per_file);
        add(list,'small','Some IDs begin with an invisible character. Expand the file to compare both counts.');
      }
    }
    if(s.inventory_only)metric(list,'Inventoried without parsing',s.inventory_only);
    metric(list,'Files with SHA-256',s.fingerprinted);
    const cov=$('coverage');
    cov.textContent='';
    if(s.partial||s.skipped)add(cov,'div',s.partial+' partial · '+s.skipped+' skipped. Expand each file for details.','alert');
    if(s.partial||s.skipped){
      const retry=action(cov,'Retry partial or skipped files',()=>{
        const targets=entries.filter(r=>['skipped','partial'].includes(r.status));
        review(targets.map(r=>r.file),false,targets);
      });
      retry.id='retry';
      add(cov,'small','If a file was too large, raise the limit above and retry. This replaces its previous result.');
    }
    if(s.duplicates_included)add(cov,'small','Duplicate copies count toward totals.');
    if(demo)add(cov,'small','This example has four protocol messages and one ordinary JSON record. Choose your own files to replace it.');
    else if(s.rpc_records) add(cov,'small','RPC records are messages between programs. Their presence alone does not confirm execution.');
    $('json').value=JSON.stringify(s,null,2);
    renderList();
  }
  const partSize=100000;
  function indexControl(r,container){
    const records=r.counts.reduce((a,b)=>a+b,0);
    const pages=Math.ceil(records/partSize);
    const header=add(container,'div');
    let part;
    if(pages>1){
      add(header,'small','Index downloads are split into parts of up to 100,000 records. Each part rechecks the entire file.');
      const label=add(header,'label','Part','index-part');
      part=add(label,'input');part.type='number';part.min=1;part.max=pages;part.value=1;part.required=true;
      add(label,'span','of '+pages.toLocaleString());
    }
    const btn=action(header,'Prepare record index',async()=>{
      if(work || (part&&!part.reportValidity()))return;
      const page=part?Number(part.value):1;
      const offset=(page-1)*partSize;
      const signal=start();
      btn.textContent='Preparing index…';
      if(part)part.disabled=true;
      output.textContent='';
      let n=0;
      const rows=['position,unit,category,recognized_method'];
      try{
        const again=await engine.scan(r.file,signal,(position,index,method)=>{
          if(n>=offset && n<offset+partSize)rows.push([position,r.kind,engine.labels[index],method].join(','));
          n++;
        },{limitMiB:r.limitMiB,onProgress:progressFor(signal,'Index')});
        if(signal.aborted)return;
        if(!r.hash||again.hash!==r.hash||again.status!==r.status||n!==records)throw new Error('Changed or incomplete');
        const tag=pages>1?'-part-'+page:'';
        const content=rows.join('\r\n')+'\r\n';
        add(output,'small','Records '+(offset+1).toLocaleString()+'–'+(offset+rows.length-1).toLocaleString()+'. Positions and recognized methods only. No payloads.');
        action(output,'Save record index',()=>save(content,'file-'+r.id+'-records'+tag+'.csv','text/csv;charset=utf-8'));
        if(pages===1)btn.hidden=true;
      }catch{
        if(!signal.aborted)toast('Could not verify this copy. Select it again.');
      }finally{
        btn.textContent='Prepare record index';
        if(part)part.disabled=false;
        finish(signal);
      }
    });
    const output=add(container,'div');
    if(part)part.oninput=()=>{output.textContent=''};
    btn.className='index-action';btn.disabled=!!work;
  }
  function fileDetail(box,r){
    if(r.file.size>r.limitMiB*MiB)add(box,'p',sizeAdvice(r.file.size),'detail');
    else if(r.note)add(box,'p',r.note,'detail');
    add(box,'small','Reviewed with a '+limitLabel(r.limitMiB)+' limit.');
    if(r.duplicate)add(box,'p','Same SHA-256 as file '+r.duplicate+'.','detail');
    if(r.history){
      const h=r.history;
      for (const [text,key] of [['Work history rows','rows'],['Distinct rows','unique'],['Exact repeats','duplicates'],['Malformed rows','malformed'],['END','ended'],['NOT_STOPPED','notStopped'],['“Not compliant” messages','notCompliant']])metric(box,text,h[key]);
      if(h.prefixedIds){
        add(box,'strong','Check for hidden ID markers');
        add(box,'small','An extra U+FEFF character can appear when exports are joined. The second count ignores one such character at the start of each ID. The original file stays unchanged.');
        metric(box,'Rows with an ID marker',h.prefixedIds);
        metric(box,'Distinct rows ignoring markers',h.normalizedUnique);
        metric(box,'“Not compliant” ignoring markers',h.normalizedNotCompliant);
      }
      add(box,'strong','Tasks by exact row');
      for(const [label,n] of Object.entries(h.tasks))metric(box,label,n);
    }
    if(r.counts.some(Boolean)){
      add(box,'small','First positions shown for each category, starting at 1.');
      r.counts.forEach((num,i)=>{
        if(!num)return;
        metric(box,engine.labels[i],num);
        add(box,'small',(r.kind==='line'?'Line':'Item')+(num>1?'s ':' ')+r.pos[i].join(', ')+(num>r.pos[i].length?' …':''));
      });
      indexControl(r,add(box,'div'));
    }
    if(r.hash){
      add(box,'strong','SHA-256');
      hashControl(box,r.hash);
    }
    const name=add(box,'code'); name.hidden=true;
    const reveal=action(box,'Show private name',()=>{
      name.hidden=!name.hidden;
      name.textContent=name.hidden?'':JSON.stringify(r.file.webkitRelativePath||r.file.name).replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'?');
      reveal.textContent=name.hidden?'Show private name':'Hide name';
    });
  }
  function renderList(){
    const f=$('filter').value;
    const rows=entries.filter(r=>({
      all:true, rpc:r.counts.slice(0,11).some(Boolean), problem:['partial','skipped'].includes(r.status),
      dupe:r.duplicate,gzip:r.gzip,script:r.script,inventory:r.status==='inventory'
    })[f]);
    const root=$('results');
    root.textContent='';
    $('list-title').textContent='Files ('+rows.length+')';
    if(!rows.length)add(root,'p','No files match this filter.','detail');
    for(const r of rows.slice(0,pageSize)){
      const entry=add(root,'details','','entry');
      const row=add(entry,'summary');
      const info=add(row,'span','','file-text');
      add(info,'strong','File '+r.id+' · '+r.format);
      add(info,'small',size(r.file.size)+(r.duplicate?' · Copy of file '+r.duplicate:''));
      const state={parsed:'Parsed',partial:'Partial',skipped:'Skipped',inventory:'Inventory'}[r.status];
      add(row,'span',state,'badge'+(r.status==='parsed'?'':r.status==='inventory'?' neutral':' warn'));
      const body=add(entry,'div','','body');
      entry.ontoggle=()=>{
        if(!entry.open)body.textContent='';
        else if(!body.childNodes.length)fileDetail(body,r);
      };
    }
    $('more').hidden=pageSize>=rows.length;
  }
  $('filter').onchange=()=>{pageSize=30;renderList()};
  $('more').onclick=()=>{pageSize+=30;renderList()};
  function resetReview(){
    entries.length=0;seen.clear();demo=false;pageSize=30;
    $('results').textContent='';$('filter').value='all';$('report').open=false;notice();overview();
  }
  async function review(files,isDemo=false,retry=null){
    const limit=limitMiB();
    if(!files.length||work||!limit)return;
    if(!retry && files.length+(demo?0:entries.length)>500){
      notice('Choose a smaller batch. Up to 500 files fit in one session.',true);return;
    }
    if(demo)resetReview();
    demo=isDemo;
    const signal=start();
    $('report').open=false;
    $('total').hidden=$('listing').hidden=true;
    notice();
    let completed=0;
    try{
      for(const file of files){
        const label='File '+(completed+1)+' of '+files.length;
        $('progress-text').textContent=label;
        const r=await engine.scan(file,signal,null,{limitMiB:limit,onProgress:progressFor(signal,label)});
        if(signal.aborted)break;
        const id=retry?retry[completed].id:entries.length+1;
        entries[id-1]={...r,id,file,limitMiB:limit};
        completed++;
      }
    }catch{
      if(!signal.aborted)notice('Could not finish this batch. Kept '+completed+' results. Try smaller batches.',true);
    }finally{
      if(work && signal===work.signal){
        if(signal.aborted)notice('Stopped after '+completed+' of '+files.length+' files.',true);
        seen.clear();
        for(const r of entries){
          r.duplicate=r.hash&&seen.get(r.hash);
          if(r.hash&&!r.duplicate)seen.set(r.hash,r.id);
        }
        if(demo&&!entries.length)demo=false;
        $('filter').value='all';pageSize=30;overview();finish(signal);
      }
    }
  }
  $('folder-box').hidden=!('webkitdirectory' in $('folder'));
  for(const id of ['files','folder']){
    $(id).onchange=event=>{
      const selected=Array.from(event.target.files);
      event.target.value='';
      review(selected);
    };
  }
  $('stop').onclick=()=>{if(work)work.abort()};
  $('demo').onclick=()=>review([new File([fixture],'example.jsonl',{type:'application/x-ndjson'})],true);
  $('export').onclick=()=>{
    save($('json').value+'\n','review-summary.json','application/json');
    toast('If the download is blocked, use Preview summary JSON.');
  };
  $('copy-report').onclick=()=>copy($('json').value,$('json'));
  const drop=$('drop');
  drop.ondragover=e=>{e.preventDefault();drop.classList.add('dragging')};
  drop.ondragleave=()=>drop.classList.remove('dragging');
  drop.ondrop=e=>{
    e.preventDefault();drop.classList.remove('dragging');
    if(Array.from(e.dataTransfer.items||[]).some(i=>i.webkitGetAsEntry?.()?.isDirectory)){
      notice('Use the Folder picker to include subfolders.',true);return;
    }
    review(Array.from(e.dataTransfer.files));
  };
  function describe(bytes,length){
    if(!bytes.length)return 'Empty file. An empty .nomedia marker can be normal.';
    const prefix=Array.from(bytes.subarray(0,16),x=>('0'+x.toString(16)).slice(-2)).join('');
    for(const [signature,format] of [['7f454c46','ELF'],['6465780a','Android DEX'],['504b0304','ZIP'],['1f8b08','Gzip'],['89504e470d0a1a0a','PNG'],['ffd8ff','JPEG'],['255044462d','PDF'],['53514c69746520666f726d6174203300','SQLite 3']]){
      if(prefix.startsWith(signature))return format+' header detected.';
    }
    if(length<=4096){
      try{
        const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
        if(/^\/(storage|sdcard|mnt)\/[^\r\n\0]+$/.test(text))return 'Looks like an Android folder path. The path stays hidden.';
        return 'Valid UTF-8 byte sequence. Format unknown.';
      }catch{return 'Binary or non-UTF-8 data. Format unknown.'}
    }
    return 'No match in the short list of known headers.';
  }
  function verify(){
    const expected=$('expected').value.replace(/\s/g,'').toLowerCase();
    const el=$('match');
    let msg='';
    if(expected){
      if(!/^[a-f0-9]{64}$/.test(expected))msg='Enter all 64 hexadecimal characters.';
      else if(!slots[0])msg='Choose file A to verify this SHA-256.';
      else msg=slots[0].hash===expected?'File A matches the reference SHA-256.':'File A has a different SHA-256.';
    }
    el.textContent=msg;
    el.classList.toggle('diff',Boolean(slots[0] && expected && slots[0].hash!==expected));
    if(!work)setBusy(false);
  }
  function showComparison(comparison){
    const area=$('verdict');
    area.hidden=!comparison;
    area.textContent='';
    if(comparison){
      const {first,changes}=comparison;
      area.classList.toggle('diff',changes!==0);
      if(!changes){
        area.textContent='Identical files';
        add(area,'small','Every byte matches. The SHA-256 fingerprints agree.');
      }else{
        area.textContent='Different files';
        add(area,'small','First difference at byte '+(first+1).toLocaleString()+' (offset '+first+'). '+(changes===1?'One byte position differs.':changes.toLocaleString()+' byte positions differ, including extra bytes.'));
      }
    }
    verify();
  }
  for(const [i,id] of ['first','second'].entries()){
    const input=$(id);
    input.onchange=async()=>{
      const file=input.files[0];input.value='';
      if(!file||work||!limitMiB())return;
      const area=$('info'+i);
      const letter=i?'B':'A';
      slots[i]=null;area.textContent='';
      input.parentElement.querySelector('span').textContent='Choose file '+letter;
      showComparison();
      if(file.size>limitMiB()*MiB){
        const retry=file.size<=1048576*MiB?' Then select it again.':'';
        add(area,'small','Over the '+limitLabel(limitMiB())+' limit. '+sizeAdvice(file.size)+retry,'alert');
        setBusy(false);
        return;
      }
      const signal=start();
      add(area,'small','Reading file…');
      const onProgress=progressFor(signal,'File '+letter);
      try{
        const {hash,prefix}=await engine.fingerprint(file,signal,onProgress);
        if(signal.aborted)return;
        slots[i]={file,hash};
        area.textContent='';
        add(area,'small',file.size.toLocaleString()+' bytes · SHA-256');
        hashControl(area,hash);
        add(area,'small',describe(prefix,file.size));
        input.parentElement.querySelector('span').textContent='Replace file '+letter;
        verify();
        if(slots[0]&&slots[1]){
          const [a,b]=slots;
          const result=await engine.compareFiles(a.file,b.file,signal,progressFor(signal,'A and B'));
          if(signal.aborted)return;
          if((result.changes===0)!==(a.hash===b.hash))throw new Error('Changed data');
          showComparison(result);
        }
      }catch{
        if(!signal.aborted)toast('Read failed. Try a fresh copy of each file.');
      }finally{
        if(work&&work.signal===signal){
          if(!slots[i])area.textContent='';
          if(signal.aborted)toast('Stopped. Choose file '+letter+' again to retry.');
          finish(signal);
        }
      }
    };
  }
  $('expected').oninput=verify;
  $('sample-hash').onclick=()=>{$('expected').value=reference;verify()};
  $('clear').onclick=()=>{
    if(work)work.abort();
    work=undefined;
    resetReview();
    slots.fill(null);
    for(const [i,id] of ['first','second'].entries()){
      $('info'+i).textContent='';
      $(id).parentElement.querySelector('span').textContent='Choose file '+(i?'B':'A');
    }
    $('expected').value='';$('hash-check').open=false;
    $('progress-box').hidden=true;
    showComparison();
    setBusy(false);
    toast('Cleared both tabs.');
  };
  if(!engine || !window.AbortController || !window.FileReader || !window.TextDecoder)return;
  $('offline-link').hidden=location.protocol!=='https:';
  // Installable offline app: keep a copy of the pages on the device. Only same-site files are cached.
  if('serviceWorker' in navigator && (location.protocol==='https:' || location.hostname==='localhost' || location.hostname==='127.0.0.1'))
    navigator.serviceWorker.register('sw.js').catch(()=>{});
  $('disabled').hidden=true;
  $('file-limit').value='32';
  updateLimit();
})();
