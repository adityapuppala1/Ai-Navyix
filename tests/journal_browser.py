"""Offline exact-component test. Synthetic identity/API; not Next/OIDC/PostgreSQL acceptance."""
from pathlib import Path
import argparse, json
from playwright.sync_api import sync_playwright, expect
from browser_path import launch
import a11y
from offline_bundle import bundle, inject_css

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('--artifacts', default=str(ROOT/'test-results/journal'))
parser.add_argument('--browser', default=None)
args = parser.parse_args()
out = Path(args.artifacts); out.mkdir(parents=True, exist_ok=True)
parts=[bundle(['apps/web/workbench/ui-kit.mjs','apps/web/workbench/releases.mjs', 'apps/web/workbench/screen.mjs','packages/browser-session/src/client.mjs','packages/browser-session/src/journal-client.mjs','apps/web/workbench/journal.mjs'])]
fixture=r'''
if(!crypto.randomUUID)Object.defineProperty(crypto,'randomUUID',{value:()=>{const b=crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;}});
const org='7c1f3a52-9e0b-4d86-a4c1-2b8e5f60d913',project='3e9a41d7-05c2-4b18-9f3e-c7a1d86b2e40',id='b82d6e19-4f73-4a0c-8d25-1e9f7c3a5b68';
window.__lab={posts:[],record:null,failAfterCommit:true,deny:false,revision:2};
const projectData=()=>({id:project,name:'Northwind Customer Portal',revision:__lab.revision,environment:'staging',builds:[{id:'BLD-001',label:'Portal 0.4.2',commitSha:'9f2c4e7a1b3d58606e0f7c2a4b91d3e85f6a0c17',artifactDigest:'sha256:'+'3b7e91c40d6a85f2e1b09c4d7a63f85e20c9d1a47b6e3f08a5c2d9e17b406f83',environment:'staging'}]});
window.fetch=async(path,init={})=>{
 if(path.endsWith('/session'))return Response.json({authenticated:true,csrfToken:'synthetic-session',expiresAt:new Date(Date.now()+600000).toISOString()});
 if(path.endsWith('/logout'))return Response.json({signedOut:true});
 if(__lab.deny&&path.includes('github-observations'))return Response.json({error:{message:'Access revoked'}},{status:404});
 if(path.endsWith('github-observations')&&init.method==='POST'){
   const body=JSON.parse(init.body);__lab.posts.push({body,key:init.headers['idempotency-key']});
   if(!__lab.record){const b=projectData().builds[0];__lab.record={id,orgId:org,projectId:project,projectRevision:2,recordedAt:new Date().toISOString(),recordSha256:'a'.repeat(64),observation:{schemaVersion:1,kind:'github-run-observation',orgId:org,projectId:project,projectRevision:2,target:{buildId:b.id,commitSha:b.commitSha,artifactDigest:b.artifactDigest,environment:b.environment},source:{repository:'example/customer-portal',repositoryId:123,id:Number(body.runId),attempt:Number(body.attempt)},summary:'Reported success',jobs:[{name:'unit-tests',conclusion:'success'}],artifactVerified:false,testCoverageVerified:false,readinessEffect:'none'}};}
   if(__lab.failAfterCommit){__lab.failAfterCommit=false;throw Error('Synthetic lost acknowledgement');}
   return Response.json({observationId:id,orgId:org,projectId:project,projectRevision:2,requestId:init.headers['idempotency-key'],recordSha256:'a'.repeat(64)});
 }
 if(path.includes('github-observations?'))return Response.json({orgId:org,projectId:project,next:null,observations:__lab.record?[{...__lab.record,target:__lab.record.observation.target,source:__lab.record.observation.source,summary:__lab.record.observation.summary,readinessEffect:'none'}]:[]});
 if(path.endsWith('/github-observations/'+id))return Response.json({...__lab.record,currentProjectRevision:__lab.revision,matchesCurrentRevision:__lab.revision===2});
 if(path.includes('readiness?'))return Response.json({projectId:project,projectRevision:__lab.revision,stage:new URL(path,'https://test.invalid').searchParams.get('stage'),environment:'staging',buildId:'BLD-001',artifactDigest:'sha256:'+'3b7e91c40d6a85f2e1b09c4d7a63f85e20c9d1a47b6e3f08a5c2d9e17b406f83',criteria:[],status:'Insufficient evidence'});
 if(path.includes('/projects?'))return Response.json({projects:[{id:project,name:'Northwind Customer Portal'}],next:null});
 return Response.json(projectData());
};
'''
checks=[]
def passed(name):
    checks.append(name)
    a11y.after_check(page,'journal_browser',name)
with sync_playwright() as p:
    browser=launch(p, args.browser)
    page=browser.new_page(viewport={'width':1440,'height':1050},reduced_motion='reduce')
    errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_content('<html><head><title>Navyix synthetic journal component test</title></head><body style="margin:0"><navyix-evidence-history></navyix-evidence-history></body></html>')
    page.add_script_tag(content=fixture+'\n'+'\n'.join(parts))
    host=page.locator('navyix-evidence-history')
    host.get_by_label('Organization ID',exact=True).fill('7c1f3a52-9e0b-4d86-a4c1-2b8e5f60d913')
    host.get_by_role('button',name='Connect organization',exact=True).click()
    expect(host.get_by_text('No saved observations',exact=True)).to_be_visible();passed('authorized project opens with empty history')
    expect(host.get_by_text('Observation ≠ approval.')).to_be_visible();passed('metadata/proof distinction remains visible')
    host.get_by_label('GitHub run ID',exact=True).fill('724912')
    host.get_by_role('button',name='Review capture').click()
    expect(host.get_by_role('dialog')).to_be_visible();passed('capture requires named confirmation')
    expect(host.get_by_role('button',name='Cancel',exact=True)).to_be_focused();passed('confirmation initially focuses Cancel')
    host.get_by_role('button',name='Cancel',exact=True).click()
    assert page.evaluate('__lab.posts.length')==0;passed('cancel makes no capture request')
    host.get_by_role('button',name='Review capture').click()
    host.get_by_role('button',name='Collect and save').click()
    expect(host.get_by_role('button',name='Retry original capture')).to_be_visible();passed('lost acknowledgement exposes safe retry')
    expect(host.get_by_role('button',name='Connect organization')).to_be_disabled();passed('uncertain save blocks context switching')
    host.get_by_role('button',name='Retry original capture').click()
    expect(host.get_by_role('heading',name='Saved evidence detail')).to_be_visible();passed('retry restores saved record and history')
    assert page.evaluate('__lab.posts.length===2 && __lab.posts[0].key===__lab.posts[1].key && JSON.stringify(__lab.posts[0].body)===JSON.stringify(__lab.posts[1].body)');passed('retry sends identical idempotency identifier and payload')
    assert host.locator('.record').count()==1;passed('no duplicate history item after retry')
    assert host.locator('dd').nth(2).inner_text()=='None';passed('saved record has no readiness effect')
    host.get_by_role('button',name='View raw record').click()
    expect(host.get_by_role('dialog')).to_contain_text('github-run-observation');passed('raw record opens in a drawer dialog')
    page.keyboard.press('Escape');expect(host.get_by_role('dialog')).to_have_count(0);passed('drawer closes with Escape')
    host.get_by_placeholder('Search by repository, run or build…').fill('zzz-none')
    expect(host.get_by_role('button',name='Clear search')).to_be_visible();assert host.locator('.record').count()==0;passed('table search shows a no-match state')
    host.get_by_role('button',name='Clear search').click();assert host.locator('.record').count()==1;passed('clearing search restores the saved observation')
    assert host.get_by_role('link',name='Review readiness blockers').count()==1;passed('next step links back to readiness blockers')
    page.screenshot(path=str(out/'history-desktop.png'),full_page=True)
    for width in [360,390,768,1440]:
        page.set_viewport_size({'width':width,'height':1000})
        page.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')  # WebKit re-lays out asynchronously after a viewport resize
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),width
        passed(f'no horizontal overflow at {width}px')
        if width==390:page.screenshot(path=str(out/'history-mobile.png'),full_page=True)
    host.get_by_role('button',name='Switch to light theme').click();page.set_viewport_size({'width':360,'height':1000})
    page.evaluate('()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))')  # WebKit re-lays out asynchronously after a viewport resize
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth');passed('light theme has no horizontal overflow at 360px')
    page.screenshot(path=str(out/'history-mobile-light.png'),full_page=True)
    host.get_by_role('button',name='Switch to dark theme').click()
    page.evaluate('__lab.revision=3')
    host.locator('.record').click()
    expect(host.get_by_text('Historical observation — project has changed since collection')).to_be_visible();passed('saved revision is labeled historical after project changes')
    page.evaluate("__lab.record.observation.source.repository='<img src=x onerror=window.injected=true>'")
    host.get_by_role('button',name='Refresh',exact=True).click()
    expect(host.locator('.record')).to_contain_text('<img src=x');assert host.locator('img').count()==0;passed('untrusted text is rendered literally, not executed')
    page.evaluate('__lab.deny=true')
    host.get_by_role('button',name='Refresh',exact=True).click()
    expect(host.get_by_role('alert')).to_contain_text('Access revoked');assert host.locator('.record').count()==0;passed('denied refresh removes loaded history')
    page.evaluate("const c=new BroadcastChannel('navyix-browser-session');c.postMessage('signed-out');c.close()")
    expect(host.get_by_role('button',name='Sign in securely')).to_be_visible();passed('cross-tab sign-out clears workspace data')
    # Verify login is a real form POST and is not intercepted by journal form handling.
    assert host.locator('form[action="/api/browser/login"]').get_attribute('method')=='post';passed('signed-out view retains the existing sign-in POST form')
    assert not errors,errors;passed('zero uncaught browser errors')
    browser.close()
(out/'browser-results.json').write_text(json.dumps({'mode':'offline synthetic exact-component','passed':len(checks),'checks':checks,'errors':errors},indent=2))
print(json.dumps({'passed':len(checks),'errors':errors}))
