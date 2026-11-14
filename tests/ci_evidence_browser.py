"""Offline component test of the signed CI deliveries section of the evidence screen.

Exact source and CSS with a synthetic API. Not live authentication, PostgreSQL, a real CI provider or GitHub.
"""
import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
from browser_path import launch
import a11y
from offline_bundle import bundle, inject_css

parser = argparse.ArgumentParser()
parser.add_argument('--offline', action='store_true', required=True)
parser.add_argument('--artifacts', default='/tmp/navyix-ci-evidence-browser')
parser.add_argument('--browser', default=None)
args = parser.parse_args()
out = Path(args.artifacts); out.mkdir(parents=True, exist_ok=True)
sources = [bundle(['apps/web/workbench/ui-kit.mjs', 'apps/web/workbench/releases.mjs', 'apps/web/workbench/screen.mjs', 'packages/browser-session/src/client.mjs',
                   'packages/browser-session/src/evidence-client.mjs', 'packages/browser-session/src/ci-client.mjs', 'apps/web/workbench/evidence.mjs'])]
fixture = r'''
window.uuidSeq=500;crypto.randomUUID=()=>`a7e2b45c-91d3-4f08-b6c1-${String(window.uuidSeq++).padStart(12,'0')}`;
window.calls=[];window.manage=true;window.empty=false;window.__channels=[];
window.BroadcastChannel=class {constructor(name){this.name=name;window.__channels.push(this)} close(){} postMessage(){}};
const ORG='0d4f8a26-c317-4e59-b0a2-6f1e93d8c457', P='9b3c5e81-7d04-4a6f-81c9-e52a0f4d7b36', REG='f16a7d03-84be-4c25-9a70-3d8e1b5c92a4';
const build={id:'BLD-001',label:'candidate 04',commitSha:'9f2c4e7a1b3d58606e0f7c2a4b91d3e85f6a0c17',artifactDigest:'sha256:'+'3b7e91c40d6a85f2e1b09c4d7a63f85e20c9d1a47b6e3f08a5c2d9e17b406f83',environment:'staging'};
const id=n=>`d3a91f07-6c42-4b8e-9a15-${String(n).padStart(12,'0')}`;
const delivery=(n,over={})=>({id:id(n),deliveryId:id(100+n),registrationId:REG,registrationLabel:'Lab runner',source:'fake-lab',signatureVerified:true,
 signedAt:new Date(Date.now()-n*60000).toISOString(),receivedAt:new Date(Date.now()-n*60000+1000).toISOString(),payloadSha256:'sha256:'+(['3b7e91c40d6a85f2e1b09c4d7a63f85e20c9d1a47b6e3f08a5c2d9e17b406f83','8d1f60a2c95b4e37f0a1d6c82b94e5f7013a6c8d29b0e47f5a1c3d96e82b0f74','c41d7e9a05b2386fd1e04a7c93b8f62e1a5d0b94f7e3a2c6819d05b4e7a3f162'][n%3]),
 runId:`fake-run-${n}`,buildId:'BLD-001',artifactDigest:build.artifactDigest,environment:'staging',projectRevision:7,association:n%3===0?'unmatched':'matched',
 associationReasons:n%3===0?['Artifact digest does not match BLD-001.']:[],registrationState:n===7?'revoked':'active',resultCount:1,...over});
window.registrations=[{id:REG,projectId:P,source:'fake-lab',label:'Lab runner',state:'active',createdAt:new Date().toISOString(),createdBy:'priya.raman@northwind.example',deliveries:7}];
window.deliveries=Array.from({length:7},(_,i)=>delivery(i+1));
window.deliveries[1].runId='<img src=x onerror="window.__xss=true">';
window.fetch=async(path,options={})=>{
 const method=options.method||'GET';window.calls.push({path,method,headers:options.headers,body:options.body});
 if(path.endsWith('/session'))return Response.json({authenticated:true,csrfToken:'synthetic',expiresAt:new Date(Date.now()+300000).toISOString()});
 if(path.endsWith('/ci/deliveries'))return Response.json({orgId:ORG,projectId:P,deliveries:window.empty?[]:window.deliveries});
 const one=path.match(/ci\/deliveries\/([0-9a-f-]{36})$/);
 if(one){const d=window.deliveries.find(x=>x.id===one[1]);return Response.json({...d,payloadBytes:300,payload:{schemaVersion:1,kind:'navyix-ci-test-results',runId:d.runId,buildId:'BLD-001',artifactDigest:d.artifactDigest,environment:'staging',executedAt:d.signedAt,results:[{testCaseId:'TST-001',testCaseRevision:1,status:'passed'}]}});}
 if(path.endsWith('/ci/registrations')&&method==='GET')return Response.json({orgId:ORG,projectId:P,canManage:window.manage,registrations:window.registrations});
 if(path.endsWith('/ci/registrations')&&method==='POST'){const key=options.headers['idempotency-key'];const r={orgId:ORG,projectId:P,registrationId:id(900),source:'fake-lab',label:JSON.parse(options.body).label,state:'active',requestId:key,fake:true,sourceLabel:'FAKE LAB SOURCE',signingSecret:'nvci1_'+'Z'.repeat(43),ingestPath:`/v1/ci/orgs/${ORG}/registrations/${id(900)}/deliveries`};window.registrations=[{id:r.registrationId,projectId:P,source:'fake-lab',label:r.label,state:'active',createdAt:new Date().toISOString(),createdBy:'priya.raman@northwind.example',deliveries:0},...window.registrations];return Response.json(r,{status:201});}
 const revoke=path.match(/ci\/registrations\/([0-9a-f-]{36})\/revoke$/);
 if(revoke){window.registrations=window.registrations.map(r=>r.id===revoke[1]?{...r,state:'revoked'}:r);return Response.json({orgId:ORG,projectId:P,registrationId:revoke[1],state:'revoked'});}
 if(path.includes('/readiness?')){const q=new URL(path,'https://navyix.test').searchParams;return Response.json({projectId:P,projectRevision:7,stage:q.get('stage'),environment:'staging',buildId:'BLD-001',artifactDigest:build.artifactDigest,status:'Insufficient evidence',criteria:[]});}
 if(path.includes('limit='))return Response.json({projects:[{id:P,name:'Customer Portal'}],next:null});
 return Response.json({id:P,name:'Customer Portal',revision:7,environment:'staging',builds:[build]});
};
'''
checks = []
def check(name, value):
    assert value, name
    checks.append(name)
    a11y.after_check(page, 'ci_evidence_browser', name)
def overflow():
    return page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
with sync_playwright() as p:
    browser = launch(p, args.browser)
    page = browser.new_page(viewport={'width': 1440, 'height': 1100}, reduced_motion='reduce')
    errors = []; page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_content('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}</style></head><body><navyix-evidence-workbench github="false" ci="true" sections="evidence"></navyix-evidence-workbench></body></html>')
    page.add_script_tag(content=fixture + '\n' + '\n'.join(sources), type='module')
    page.get_by_role('button', name='Connect organization').wait_for()
    inject_css(page, 'navyix-evidence-workbench', 'ui-kit.css', 'screen.css', 'evidence.css')
    check('GitHub inspector is hidden when only CI evidence is enabled', page.get_by_role('button', name='Inspect GitHub evidence').count() == 0)
    page.get_by_label('Organization ID', exact=True).fill('0d4f8a26-c317-4e59-b0a2-6f1e93d8c457')
    page.get_by_role('button', name='Connect organization').click()
    page.get_by_role('heading', name='Results received from CI').wait_for()
    check('deliveries table lists signed records with pagination', page.get_by_text('1–5 of 7').count() == 1)
    check('fake source is labelled and never called independent', page.get_by_text('FAKE LAB SOURCE · not independent', exact=True).count() == 1 and page.get_by_text('Test source only.', exact=False).count() == 1)
    check('association status stays distinct and matched is never shown as verified', page.get_by_text('Not matched', exact=True).count() >= 1 and page.get_by_text('Matched · not independently verified', exact=True).count() >= 1 and page.get_by_text('Matched', exact=True).count() == 0)
    check('payload markup is escaped', page.evaluate("!window.__xss && document.querySelector('navyix-evidence-workbench').shadowRoot.querySelectorAll('td img').length===0"))
    page.get_by_role('searchbox', name='Search Signed CI deliveries').fill('fake-run-3')
    check('search filters deliveries', page.get_by_text('1 item', exact=True).count() == 1)
    page.get_by_role('searchbox', name='Search Signed CI deliveries').fill('nothing-matches')
    check('no-match state offers clearing the search', page.get_by_role('button', name='Clear search').count() == 1)
    page.get_by_role('button', name='Clear search').click()
    check('clearing search restores all deliveries', page.get_by_text('7 items', exact=True).count() == 1)
    page.get_by_role('button', name='Run', exact=True).click()
    check('sorting by run is announced in the caption', 'sorted by Run' in page.locator('navyix-evidence-workbench').evaluate("e=>e.shadowRoot.querySelector('[data-k-table=ci-deliveries] caption').textContent"))
    page.get_by_role('button', name='fake-run-1 Delivery').click()
    page.get_by_role('dialog').wait_for()
    dialog = page.get_by_role('dialog')
    text = dialog.text_content().lower()
    check('delivery opens in a drawer with provenance', dialog.count() == 1 and 'payload digest' in text and 'delivery id' in text and 'received at' in text)
    check('drawer states the delivery is not independent evidence', 'not independent evidence' in text and 'not independently verified' in text and 'authenticates the sender only' in text)
    page.keyboard.press('Escape'); expect(page.get_by_role('dialog')).to_have_count(0)
    check('drawer closes with Escape', page.get_by_role('dialog').count() == 0)
    page.get_by_role('searchbox', name='Search Signed CI deliveries').fill('fake-run-7')
    check('deliveries from a revoked source are shown as source revoked, not hidden', page.get_by_text('Source revoked', exact=True).count() == 1)
    page.get_by_role('button', name='Clear search').count() or None
    page.get_by_role('searchbox', name='Search Signed CI deliveries').fill('')
    page.get_by_role('button', name='Register CI source').click()
    page.get_by_role('dialog').get_by_label('Label').fill('Second runner')
    page.get_by_role('dialog').get_by_role('button', name='Register source').click()
    page.get_by_role('heading', name='Signing key').wait_for()
    check('signing key is shown once in a drawer with the delivery endpoint', page.get_by_role('textbox', name='Signing key').input_value().startswith('nvci1_') and 'delivery endpoint' in page.get_by_role('dialog').text_content().lower())
    check('registration sends an idempotency key and CSRF header', page.evaluate("calls.some(c=>c.method==='POST'&&c.path.endsWith('/ci/registrations')&&c.headers['idempotency-key']&&c.headers['x-navyix-csrf'])"))
    page.get_by_role('button', name='I stored the key').click(); expect(page.get_by_role('dialog')).to_have_count(0)
    check('registration is announced by a status toast', page.get_by_role('status').filter(has_text='CI source registered').count() == 1)
    page.wait_for_function("!document.querySelector('navyix-evidence-workbench').shadowRoot.innerHTML.includes('Z'.repeat(43))", timeout=5000)
    check('the key is not kept in the page after the drawer closes', 'Z' * 43 not in page.locator('navyix-evidence-workbench').evaluate('e=>e.shadowRoot.innerHTML'))
    page.get_by_role('button', name='Revoke Second runner').click()
    page.get_by_role('alertdialog').wait_for()
    check('revoke confirmation is an alert dialog that focuses Cancel', page.get_by_role('alertdialog').count() == 1 and page.evaluate("document.querySelector('navyix-evidence-workbench').shadowRoot.activeElement?.textContent.trim()==='Cancel'"))
    page.get_by_role('alertdialog').get_by_role('button', name='Revoke source').click()
    page.get_by_role('status').filter(has_text='CI source revoked').wait_for()
    check('revoked source is shown as revoked', page.get_by_text('Revoked', exact=True).count() >= 1)
    page.screenshot(path=str(out / 'ci-evidence-desktop.png'), full_page=True)
    for width in [360, 390, 768, 1440]:
        page.set_viewport_size({'width': width, 'height': 1050})
        check(f'no page overflow at {width}px', overflow())
    page.get_by_role('button', name='Switch to light theme').click()
    page.set_viewport_size({'width': 360, 'height': 1050})
    check('light theme has no overflow at 360px', overflow())
    page.screenshot(path=str(out / 'ci-evidence-mobile-light.png'), full_page=True)
    page.get_by_role('button', name='Switch to dark theme').click()
    page.set_viewport_size({'width': 1440, 'height': 1100})
    page.evaluate("window.manage=false;window.empty=true")
    page.get_by_role('button', name='Refresh').click()
    page.get_by_text('No signed deliveries yet', exact=True).wait_for()
    check('viewer sees an empty state and no registration controls', page.get_by_role('button', name='Register CI source').count() == 0 and page.get_by_role('button', name='Revoke Lab runner').count() == 0)
    check('browser never receives an authorization header', page.evaluate("calls.every(c=>!c.headers?.authorization)"))
    check('machine ingestion is never called from the browser', page.evaluate("calls.every(c=>!c.path.includes('/v1/ci/'))"))
    check('no uncaught JavaScript errors', not errors)
    result = {'mode': 'offline-exact-component-synthetic-api', 'passed': len(checks), 'checks': checks, 'javascriptErrors': errors,
              'limitations': ['Not live authentication, PostgreSQL, Next.js, a real CI provider or GitHub. The connected lab covers the real stack.']}
    (out / 'browser.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(result, indent=2))
    browser.close()
