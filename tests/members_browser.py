"""Offline exact-component checks for the G4 Members & data screen with synthetic API/session data.

No PostgreSQL, identity provider or export of real data; the server decisions are simulated so the rendered
confirmations, retry, protected rows, usage and download behaviour can be checked. Live behaviour is covered by
packages/server/test/lifecycle-live.test.mjs and the connected lab.
"""
from pathlib import Path
import argparse, json
from playwright.sync_api import sync_playwright
from browser_path import launch
import a11y
from offline_bundle import bundle, inject_css


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--artifacts', default='test-results/members'); args = parser.parse_args()
    out = Path(args.artifacts); out.mkdir(parents=True, exist_ok=True); checks = []; errors = []

    def check(label, value):
        assert value, label
        checks.append(label)
        a11y.after_check(page,'members_browser',label)
    with sync_playwright() as p:
        browser = launch(p)
        page = browser.new_page(viewport={'width': 1440, 'height': 1100}, reduced_motion='reduce', accept_downloads=True)
        page.on('pageerror', lambda e: errors.append(str(e))); page.set_default_timeout(5000)
        page.set_content('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;background:#071320"><div style="color:#b0bdcd;padding:8px 24px;font:12px system-ui">Component test · synthetic members and usage · no real data</div></body></html>')
        page.add_script_tag(content='''
        window.id=n=>{let x=(n*2654435761+97)%2147483647;const h=()=>{x=(x*48271)%2147483647;return x.toString(16).padStart(8,'0')};const a=(0x4a1c0000+n).toString(16),b=h(),c=h(),d=h();h();return a+'-'+b.slice(0,4)+'-4'+b.slice(4,7)+'-'+'89ab'[parseInt(c[0],16)%4]+c.slice(1,4)+'-'+d+c.slice(4,8)};window.counter=100;
        crypto.randomUUID=()=>id(counter++);
        window.calls=[];window.receipts=new Map();window.mode='normal';window.lose=true;window.org=id(1);window.deletion=null;window.actorRole='OWNER';
        window.members=[
          {userId:id(2),email:'priya.raman@northwind.example',role:'OWNER',status:'active',revision:0,self:true,accountActive:true,erasure:null},
          {userId:id(3),email:'daniel.brooks@northwind.example',role:'VIEWER',status:'active',revision:0,self:false,accountActive:true,erasure:null}];
        // Mirrors the server's flags; the real rules are enforced in SQL (lifecycle-live tests).
        const listed=()=>members.map(m=>{const owner=actorRole==='OWNER';return {...m,changeable:!m.self&&m.status!=='removed',
          transferable:owner&&!m.self&&m.role!=='OWNER'&&m.status==='active',restorable:owner&&m.status==='removed'&&!m.erasure,erasable:owner&&m.status==='removed'&&!m.erasure};});
        const usage=()=>({orgId:org,organizationName:'Navyix Engineering',actorRole:'OWNER',measuredAt:new Date().toISOString(),deletionRequest:deletion,
          usage:[['projects',3,100],['activeMembers',members.filter(m=>m.status==='active').length,null],['inactiveMembers',members.filter(m=>m.status!=='active').length,null],
            ['pendingInvitations',1,50],['invitationRecords',4,200],['savedAssessments',2,null],['githubObservations',0,null],['ciDeliveries',0,null],['aiProviderKeys',1,50],['aiUsageRecords',3,null],['auditEvents',12,null]].map(([key,used,limit])=>({key,used,limit}))});
        window.fetch=async(path,init={})=>{
          const key=init.headers?.['idempotency-key'];calls.push({path,method:init.method||'GET',body:init.body,key});
          if(path.endsWith('/session'))return Response.json({authenticated:true,csrfToken:'synthetic-csrf',expiresAt:new Date(Date.now()+3600000).toISOString()});
          if(path.endsWith('/logout'))return Response.json({signedOut:true});
          if(path.includes('/me/organizations'))return Response.json({organizations:[{id:org,name:'Navyix Engineering',role:'OWNER'}],next:null});
          if(mode==='denied')return Response.json({error:{code:'NOT_FOUND',message:'Organization, member or request is unavailable for this account.'}},{status:404});
          if(path.endsWith('/lifecycle/usage'))return Response.json(usage());
          if(path.includes('/lifecycle/members?'))return Response.json({orgId:org,actorRole,members:listed(),next:null});
          if(path.endsWith('/lifecycle/export'))return Response.json({format:'navyix-organization-export/2',exportedAt:new Date().toISOString(),requestId:key,organization:{id:org,name:'Navyix Engineering',slug:'navyix-eng'},members:members.map(m=>({userId:m.userId,email:m.email,role:m.role,status:m.status})),projects:[{id:id(9),name:'Synthetic'}],savedAssessments:[{id:'ASM-001',pad:'x'.repeat(4000000)}],githubObservations:[],ciDeliveries:[],ciRegistrations:[],invitations:[],deletionRequests:[],erasureRequests:[],auditEvents:[]});
          const m=/members\\/([^/]+)\\/(suspend|reactivate|remove|restore|transfer-ownership)$/.exec(path);
          if(m){
            if(receipts.has(key))return Response.json(receipts.get(key));
            const row=members.find(r=>r.userId===m[1]),status={suspend:'suspended',reactivate:'active',remove:'removed',restore:'active','transfer-ownership':'active'}[m[2]];
            row.status=status;row.revision++;
            if(m[2]==='restore')row.role='VIEWER';
            if(m[2]==='transfer-ownership'){row.role='OWNER';members[0].role='ADMIN';actorRole='ADMIN';}
            const result={orgId:org,userId:row.userId,status,revision:row.revision,requestId:key,...(m[2]==='restore'?{role:'VIEWER'}:m[2]==='transfer-ownership'?{role:'OWNER',previousOwnerRole:'ADMIN'}:{})};receipts.set(key,result);
            if(lose){lose=false;throw new Error('Simulated lost response after commit');}
            return Response.json(result);
          }
          const er=/members\\/([^/]+)\\/erasure-requests$/.exec(path);
          if(er){const row=members.find(r=>r.userId===er[1]);row.revision++;row.erasure={id:id(70),state:'requested',requestedAt:new Date().toISOString()};
            return Response.json({orgId:org,userId:row.userId,status:'removed',revision:row.revision,erasureRequestId:id(70),state:'requested',requestedAt:row.erasure.requestedAt,requestId:key},{status:201});}
          if(path.endsWith('/erasure-requests/'+id(70)+'/cancel')){const row=members.find(r=>r.erasure);row.erasure=null;row.revision++;
            return Response.json({orgId:org,userId:row.userId,erasureRequestId:id(70),state:'cancelled',requestId:key});}
          if(path.endsWith('/deletion-requests')){deletion={id:id(7),requestedAt:new Date().toISOString(),reason:JSON.parse(init.body).reason};return Response.json({orgId:org,deletionRequestId:id(7),state:'requested',requestedAt:deletion.requestedAt,requestId:key},{status:201});}
          if(path.endsWith('/cancel')){deletion=null;return Response.json({orgId:org,deletionRequestId:id(7),state:'cancelled',requestId:key});}
          return Response.json({error:{code:'NOT_FOUND',message:'unknown'}},{status:404});
        };''')
        page.add_script_tag(content=bundle(['apps/web/workbench/ui-kit.mjs', 'apps/web/workbench/releases.mjs', 'apps/web/workbench/screen.mjs', 'packages/browser-session/src/client.mjs', 'packages/browser-session/src/lifecycle-client.mjs', 'apps/web/workbench/members.mjs']))
        page.evaluate("()=>{window.app=document.createElement('navyix-members');document.body.append(app);}")
        inject_css(page, 'navyix-members', 'ui-kit.css', 'screen.css', 'members.css')
        page.get_by_label('Organization', exact=True).select_option(page.evaluate('org'))
        page.get_by_text('daniel.brooks@northwind.example', exact=True).wait_for()
        check('own owner row is protected and offers no controls', page.get_by_text('Your membership · protected', exact=True).is_visible() and page.locator('[data-user="' + page.evaluate('id(2)') + '"]').count() == 0)
        check('usage shows enforced limits and states when no limit is enforced', page.locator('.usage-item', has_text='Projects').locator('strong').inner_text() == '3' and page.get_by_text('No enforced limit').count() >= 1 and page.locator('meter').count() == 4)
        check('usage is labelled as not a bill', page.get_by_text('Not a bill.', exact=False).is_visible())
        page.get_by_role('button', name='Suspend', exact=True).click()
        page.get_by_role('dialog').wait_for()
        check('suspension confirmation focuses Cancel', page.evaluate("app.shadowRoot.activeElement?.textContent.trim()==='Cancel'"))
        page.get_by_role('button', name='Cancel', exact=True).click()
        check('cancelling sends nothing', page.evaluate("!calls.some(x=>x.method==='POST')"))
        page.get_by_role('button', name='Suspend', exact=True).click()
        page.get_by_role('button', name='Suspend member', exact=True).click()
        page.get_by_role('button', name='Retry original request').wait_for()
        first = page.evaluate("calls.filter(x=>x.method==='POST').at(-1)")
        check('lost response keeps one pending change and the listed revision', page.evaluate('Boolean(app.client.pending) && receipts.size===1') and json.loads(first['body']) == {'expectedRevision': 0})
        page.get_by_role('button', name='Retry original request').click()
        page.get_by_role('button', name='Reactivate', exact=True).wait_for()
        retried = page.evaluate("calls.filter(x=>x.method==='POST').at(-1)")
        check('retry reuses the original request ID and body', first['key'] == retried['key'] and first['body'] == retried['body'])
        check('suspended status and new revision are shown', page.locator('.k-badge', has_text='suspended').count() == 1 and page.get_by_text('Revision 1', exact=True).is_visible())
        page.get_by_role('button', name='Remove', exact=True).click()
        page.get_by_role('button', name='Remove member', exact=True).click()
        page.wait_for_function("!app.busy && members[1].status==='removed'")
        check('removed member offers restore and erasure request, not reactivation', page.get_by_text('Removed', exact=True).is_visible() and page.get_by_role('button', name='Reactivate', exact=True).count() == 0
              and page.get_by_role('button', name='Restore', exact=True).is_visible() and page.get_by_role('button', name='Request erasure', exact=True).is_visible())
        page.get_by_role('button', name='Request erasure', exact=True).click()
        page.get_by_role('dialog').wait_for()
        check('erasure dialog focuses the reason field and explains nothing is erased now', page.evaluate("app.shadowRoot.activeElement?.id==='erasure-reason'") and page.get_by_text('Nothing is erased now', exact=False).is_visible())
        page.get_by_role('button', name='Record erasure request', exact=True).click()
        page.get_by_role('alert').wait_for()
        check('an empty erasure reason sends nothing', page.evaluate("!calls.some(x=>x.path.includes('erasure-requests'))"))
        page.get_by_role('button', name='Request erasure', exact=True).click()
        page.locator('#erasure-reason').fill('Left the company')
        page.get_by_role('button', name='Record erasure request', exact=True).click()
        page.get_by_role('button', name='Cancel erasure', exact=True).wait_for()
        sent = page.evaluate("calls.filter(x=>x.path.includes('erasure-requests')).at(-1)")
        check('erasure request carries the listed revision and reason; restore is withheld while it is open',
              json.loads(sent['body']) == {'expectedRevision': 2, 'reason': 'Left the company'} and page.locator('.k-badge', has_text='erasure requested').count() == 1
              and page.get_by_role('button', name='Restore', exact=True).count() == 0)
        page.get_by_role('button', name='Cancel erasure', exact=True).click()
        page.get_by_role('button', name='Restore', exact=True).wait_for()
        check('cancelling the erasure request brings restore back', page.evaluate("members[1].erasure===null"))
        page.get_by_role('button', name='Restore', exact=True).click()
        page.get_by_role('button', name='Restore member', exact=True).click()
        page.get_by_role('button', name='Make owner', exact=True).wait_for()
        check('restored member is active again as a viewer with ownership transfer offered', page.evaluate("members[1].status==='active' && members[1].role==='VIEWER'"))
        with page.expect_download() as info:
            page.get_by_role('button', name='Export organization data', exact=True).click()
        saved = out / 'export.json'; info.value.save_as(str(saved))
        doc = json.loads(saved.read_text(encoding='utf-8'))
        check('export above 3.5 MB is an actual JSON download of the validated document', doc['format'] == 'navyix-organization-export/2' and saved.stat().st_size > 3_500_000 and info.value.suggested_filename.startswith('navyix-export-navyix-eng-'))
        page.get_by_label('Reason').fill('Closing the pilot')
        page.get_by_label('Type the organization slug to confirm').fill('navyix-eng')
        page.get_by_role('button', name='Request deletion', exact=True).click()
        page.get_by_role('button', name='Record deletion request', exact=True).click()
        page.get_by_role('button', name='Cancel deletion request').wait_for()
        check('deletion request is recorded, explained as operator-processed, and cancellable', page.get_by_text('nothing is deleted automatically', exact=False).is_visible())
        page.get_by_role('button', name='Cancel deletion request').click()
        page.get_by_role('button', name='Request deletion', exact=True).wait_for()
        check('cancelling the deletion request restores the request form', page.evaluate('deletion===null'))
        page.screenshot(path=str(out / 'members-desktop.png'), full_page=True)
        for width in [360, 390, 768, 1440]:
            page.set_viewport_size({'width': width, 'height': 1000})
            check('no page overflow at ' + str(width), page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
            if width == 390: page.screenshot(path=str(out / 'members-mobile.png'), full_page=True)
        page.get_by_role('button', name='Switch to light theme').click()
        check('light theme has no page overflow', page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
        page.screenshot(path=str(out / 'members-mobile-light.png'), full_page=True)
        page.get_by_role('button', name='Switch to dark theme').click()
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.get_by_role('button', name='Make owner', exact=True).click()
        page.get_by_role('dialog').wait_for()
        check('ownership transfer confirmation focuses Cancel and warns about losing owner controls', page.evaluate("app.shadowRoot.activeElement?.textContent.trim()==='Cancel'") and page.get_by_text('You become an administrator', exact=False).is_visible())
        page.get_by_role('button', name='Transfer ownership', exact=True).click()
        page.get_by_text('Only organization owners can export data or request deletion.', exact=True).wait_for()
        check('after the transfer the screen shows administrator controls only', page.evaluate("app.client.actorRole==='ADMIN'") and page.get_by_role('button', name='Make owner', exact=True).count() == 0)
        page.evaluate("mode='denied'"); page.get_by_role('button', name='Refresh', exact=True).click()
        page.get_by_role('alert').wait_for()
        check('access denial clears members and usage', page.evaluate('app.client.rows.length===0 && app.client.usage===null'))
        page.evaluate("app.channel.onmessage({data:'signed-out'})")
        page.get_by_role('button', name='Sign in securely').wait_for()
        check('cross-tab sign-out clears organization state', page.evaluate('!app.client.pending && app.orgs.length===0 && app.client.orgId===null'))
        check('no member identity or export travels in a URL', page.evaluate("calls.every(x=>!x.path.includes('@'))"))
        check('no uncaught browser JavaScript exceptions', not errors)
        browser.close()
    result = {'scope': 'offline exact-component/client, synthetic API/session, no PostgreSQL or provider calls', 'passed': len(checks), 'checks': checks, 'errors': errors}
    (out / 'results.json').write_text(json.dumps(result, indent=2) + '\n'); print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
