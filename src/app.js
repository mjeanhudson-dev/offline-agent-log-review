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
  function size(n) {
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
  function setBusy(value) {
    for (const id of ['files','folder','demo','export','first','second','tab-review','tab-compare','more','filter']) $(id).disabled=value;
    for (const el of document.querySelectorAll('.index-action')) el.disabled=value;
    $('clear').hidden = !value && !entries.length && !slots.some(Boolean) && !$('expected').value;
  }
  function start() {
    work = new AbortController();
    setBusy(true);
    return work.signal;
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
    if(s.duplicates_included)add(cov,'small','Duplicate copies count toward totals.');
    if(demo)add(cov,'small','This example has four protocol messages and one ordinary JSON record. Choose your own files to replace it.');
    else if(s.rpc_records) add(cov,'small','RPC records are messages between programs. Their presence alone does not confirm execution.');
    $('json').value=JSON.stringify(s,null,2);
    renderList();
  }
  async function lineIndex(r,holder,button) {
    if(work)return;
    const signal=start();
    button.textContent='Preparing index…';
    const rows=['position,unit,category,recognized_method'];
    try{
      const again=await engine.scan(r.file,signal,(position,index,method)=>{
        rows.push([position,r.kind,engine.labels[index],method].join(','));
      });
      if(signal.aborted)return;
      if(!r.hash || again.hash!==r.hash || again.status!==r.status || rows.length!==1+r.counts.reduce((a,b)=>a+b,0)){
        throw new Error('Changed or incomplete');
      }
      button.remove();
      add(holder,'small','Local CSV with one line per counted record. Includes position and recognized methods only. No payloads.');
      action(holder,'Save record index',()=>save(rows.join('\r\n')+'\r\n','file-'+r.id+'-records.csv','text/csv;charset=utf-8'));
    }catch{
      if(!signal.aborted){
        button.textContent='Prepare record index';
        toast('Could not verify this copy. Select it again.');
      }
    }finally{finish(signal)}
  }
  function fileDetail(box,r){
    if(r.note)add(box,'p',r.note,'detail');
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
      const area=add(box,'div');
      const btn=action(area,'Prepare record index',()=>lineIndex(r,area,btn));
      btn.className='index-action';btn.disabled=!!work;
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
  async function review(files,isDemo=false){
    if(!files.length||work)return;
    if(files.length+(demo?0:entries.length)>500){
      notice('Choose a smaller batch. Up to 500 files fit in one session.',true);return;
    }
    if(demo)resetReview();
    demo=isDemo;
    const signal=start();
    $('progress-box').hidden=false;
    $('progress').max=files.length;$('progress').value=0;
    $('report').open=false;
    $('total').hidden=$('listing').hidden=true;
    notice();
    let stopped=false;
    try{
      for(const file of files){
        notice('Reading '+($('progress').value+1)+' of '+files.length+'…');
        const r=await engine.scan(file,signal);
        if(signal.aborted)break;
        const id=entries.length+1;
        const duplicate=r.hash && seen.get(r.hash);
        if(r.hash&&!duplicate)seen.set(r.hash,id);
        entries.push({...r,id,file,duplicate});
        $('progress').value++;
      }
    }catch{stopped=true}
    finally{
      if(work && signal===work.signal){
        if(stopped||signal.aborted)notice('Stopped. Kept '+$('progress').value+' of '+files.length+' files from this batch.',true);
        else notice();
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
  function describe(bytes){
    if(!bytes.length)return 'Empty file. An empty .nomedia marker can be normal.';
    const prefix=Array.from(bytes.subarray(0,16),x=>('0'+x.toString(16)).slice(-2)).join('');
    for(const [signature,format] of [['7f454c46','ELF'],['6465780a','Android DEX'],['504b0304','ZIP'],['1f8b08','Gzip'],['89504e470d0a1a0a','PNG'],['ffd8ff','JPEG'],['255044462d','PDF'],['53514c69746520666f726d6174203300','SQLite 3']]){
      if(prefix.startsWith(signature))return format+' header detected.';
    }
    if(bytes.length<=4096){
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
  function showComparison(){
    const [a,b]=slots, area=$('verdict');
    area.hidden=!a||!b;
    area.textContent='';
    if(a&&b){
      const shorter=Math.min(a.bytes.length,b.bytes.length);
      let first=-1,changes=Math.abs(a.bytes.length-b.bytes.length);
      for(let i=0;i<shorter;i++){
        if(a.bytes[i]!==b.bytes[i]){if(first===-1)first=i;changes++}
      }
      area.classList.toggle('diff',changes!==0);
      if(!changes){
        area.textContent='Identical files';
        add(area,'small','Every byte matches. The SHA-256 fingerprints agree.');
      }else{
        if(first===-1)first=shorter;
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
      if(!file||work)return;
      const area=$('info'+i);
      const signal=start();
      slots[i]=null;area.textContent='';
      add(area,'small','Reading file…');
      showComparison();
      try{
        const bytes=await engine.read(file,signal);
        const hash=await engine.digest(bytes,signal);
        if(signal.aborted)return;
        slots[i]={bytes,hash};
        area.textContent='';
        add(area,'small',bytes.length.toLocaleString()+' bytes · SHA-256');
        hashControl(area,hash);
        add(area,'small',describe(bytes));
        input.parentElement.querySelector('span').textContent='Replace file '+(i?'B':'A');
      }catch{
        if(signal.aborted)return;
        area.textContent='';
        add(area,'small',file.size>33554432?'Choose a file up to 32 MiB.':'Read failed. Try a copy in Documents.','alert');
      }finally{if(!signal.aborted){finish(signal);showComparison()}}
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
  $('disabled').hidden=true;
  setBusy(false);
})();
