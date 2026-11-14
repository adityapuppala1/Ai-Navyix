"""Offline exact-component checks for the AI usage analytics screen with synthetic API/session data.

No PostgreSQL or provider calls: synthetic usage rows (metadata only) exercise the summary cards, inline SVG charts,
breakdowns, filters with the kit calendar, table search/sort/pagination, details drawer, CSV export and the price
editor. Real rows are covered by the integration lab live SQL tests and the connected lab.
"""
from pathlib import Path
import argparse, json
from playwright.sync_api import sync_playwright
from browser_path import launch
import a11y
from offline_bundle import bundle, inject_css


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--artifacts', default='test-results/ai-usage'); parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    out = Path(args.artifacts); out.mkdir(parents=True, exist_ok=True); checks = []; errors = []

    def check(label, value):
        assert value, label
        checks.append(label)
        a11y.after_check(page, 'ai_usage_browser', label)
    with sync_playwright() as p:
        browser = launch(p)
        page = browser.new_page(viewport={'width': 1440, 'height': 1100}, reduced_motion='reduce', accept_downloads=True)
        page.on('pageerror', lambda e: errors.append(str(e))); page.set_default_timeout(5000)
        page.set_content('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AI usage</title></head><body style="margin:0;background:#071320"></body></html>')
        page.add_script_tag(content='''
        window.id=n=>{let x=(n*2654435761+97)%2147483647;const h=()=>{x=(x*48271)%2147483647;return x.toString(16).padStart(8,'0')};const a=(0x4a1c0000+n).toString(16),b=h(),c=h(),d=h();h();return a+'-'+b.slice(0,4)+'-4'+b.slice(4,7)+'-'+'89ab'[parseInt(c[0],16)%4]+c.slice(1,4)+'-'+d+c.slice(4,8)};window.counter=100;crypto.randomUUID=()=>id(counter++);
        window.calls=[];window.org=id(1);window.role='OWNER';window.prices=[];
        const day=d=>new Date(Date.now()-d*86400000).toISOString();
        window.rows=Array.from({length:14},(_,i)=>({id:id(200+i),occurredAt:day(i%5),projectId:id(2),projectName:'Northwind Customer Portal',actor:i%2?'priya.raman@northwind.example':'Erased member 7f3a',
          purpose:'gap_review',provider:i%3?'anthropic':'ollama',model:i%3?'claude-opus-5-5':'llama3.2:latest',credentialId:id(40),runId:id(300+i),
          inputTokens:1000+i,outputTokens:200,totalTokens:1200+i,contextWindow:i%3?1000000:null,estimatedCost:i%3?0.008+i/1e6:0,currency:'USD',latencyMs:100+i*10,
          httpStatus:i===4?429:200,providerRequestId:'req_'+i,finishReason:i===4?null:'end_turn',outcome:i===4?'failed':'succeeded',errorCode:i===4?'PROVIDER_RATE_LIMITED':null,
          errorMessage:i===4?'The provider rate limit was reached.':null}));
        rows.push({...rows[1],id:id(299),model:'=HYPERLINK("http://x")',providerRequestId:'req_formula'});
        const summary=list=>({calls:list.length,inputTokens:list.reduce((t,r)=>t+(r.inputTokens||0),0),outputTokens:list.reduce((t,r)=>t+(r.outputTokens||0),0),
          estimatedCost:list.reduce((t,r)=>t+(r.estimatedCost||0),0),unpricedCalls:0,avgLatencyMs:150,p95LatencyMs:230,errorRate:list.filter(r=>r.outcome!=='succeeded').length/Math.max(1,list.length)});
        window.fetch=async(path,init={})=>{
          const method=init.method||'GET',key=init.headers?.['idempotency-key'],body=init.body?JSON.parse(init.body):null;calls.push({path,method,body:init.body,key});
          if(path.endsWith('/session'))return Response.json({authenticated:true,csrfToken:'synthetic-csrf',expiresAt:new Date(Date.now()+3600000).toISOString()});
          if(path.includes('/me/organizations'))return Response.json({organizations:[{id:org,name:'Navyix Engineering',role}],next:null});
          if(path.endsWith('/ai/catalogue'))return Response.json({providers:[{id:'anthropic',name:'Anthropic',fields:['apiKey'],pricedModels:['claude-opus-5-5']},{id:'ollama',name:'Ollama (local)',local:true,fields:['baseUrl'],pricedModels:[]}],notBuilt:[],keysEnabled:true,localEndpoints:[]});
          if(role==='VIEWER'&&path.includes('/ai/'))return Response.json({error:{code:'ROLE_FORBIDDEN',message:'Only organization owners and admins can see AI usage.'}},{status:403});
          if(path.endsWith('/ai/prices')&&method==='GET')return Response.json({orgId:org,prices});
          if(path.endsWith('/ai/prices')&&method==='POST'){prices=[{...body,updatedAt:new Date().toISOString()}];return Response.json({provider:body.provider,model:body.model,requestId:key});}
          if(path.includes('/ai/usage')){const q=new URL(path,'https://x').searchParams;const list=rows.filter(r=>(!q.get('provider')||r.provider===q.get('provider'))&&(!q.get('status')||r.outcome===q.get('status')));
            const by=k=>[...new Set(list.map(r=>r[k]))].map(v=>({key:v,...summary(list.filter(r=>r[k]===v))}));
            const days=[...new Set(list.map(r=>r.occurredAt.slice(0,10)))].sort().map(d=>({day:d,...summary(list.filter(r=>r.occurredAt.startsWith(d)))}));
            return Response.json({from:q.get('from'),to:q.get('to'),summary:summary(list),series:days,byProvider:by('provider'),byModel:by('model'),rows:list});}
          return Response.json({error:{code:'NOT_FOUND',message:'unknown'}},{status:404});
        };''')
        page.add_script_tag(content=bundle(['apps/web/workbench/ui-kit.mjs', 'apps/web/workbench/releases.mjs', 'apps/web/workbench/screen.mjs', 'packages/browser-session/src/client.mjs', 'packages/browser-session/src/ai-client.mjs',
                                            'apps/web/workbench/provider-logos.mjs', 'apps/web/workbench/ai-providers.mjs', 'apps/web/workbench/ai-usage.mjs']))
        page.evaluate("()=>{window.app=document.createElement('navyix-ai-usage');document.body.append(app);}")
        inject_css(page, 'navyix-ai-usage', 'ui-kit.css', 'screen.css', 'ai-usage.css')
        page.get_by_role('heading', name='Summary').wait_for()
        check('summary cards show calls, tokens, cost, latency and error rate', all(page.locator('.stat dt', has_text=t).count() for t in ['Calls', 'Tokens in', 'Tokens out', 'Estimated cost', 'Average time', 'p95 time', 'Error rate']))
        check('costs are labelled as estimates', page.get_by_text('Costs are estimates', exact=False).first.is_visible())
        check('time-series charts are inline SVG with an accessible name', page.locator('figure.chart svg[role="img"]').count() == 2 and 'per day from' in page.locator('figure.chart svg').first.get_attribute('aria-label'))
        check('breakdowns by provider and by model are shown', page.get_by_role('heading', name='By provider').is_visible() and page.get_by_role('heading', name='By model').is_visible())
        check('the calls table paginates (10 of 15)', page.get_by_text('1–10 of 15', exact=True).is_visible())
        page.get_by_placeholder('Search provider, model, project, user, status, request id…').fill('PROVIDER_RATE')
        check('table search filters by error code', page.get_by_text('1 item', exact=True).is_visible())
        page.get_by_placeholder('Search provider, model, project, user, status, request id…').fill('')
        page.locator('[data-k-sort="latencyMs"]').click()
        first = page.locator('table.k-table tbody tr').first.inner_text()
        check('table sorts by time taken', '100 ms' in first)
        page.locator('[data-k-sort="latencyMs"]').click()
        page.get_by_text('1–10 of 15', exact=True).wait_for()
        page.locator('button.link').first.click()
        drawer = page.locator('dialog.k-drawer')
        drawer.wait_for()
        check('details drawer shows status code, tokens, context share, cost, time, request id and finish reason',
              all(drawer.get_by_text(t, exact=True).count() for t in ['HTTP status code', 'Input tokens', 'Context window used', 'Estimated cost', 'Time taken', 'Provider request / response id', 'Finish reason']))
        check('drawer states that only response metadata is stored and links to the stored draft', drawer.get_by_text('only metadata is stored', exact=False).is_visible() and drawer.get_by_role('link', name='Open the stored draft').get_attribute('href').startswith('/workspace/assistant#run='))
        drawer.get_by_role('button', name='Close', exact=True).last.click()
        page.get_by_label('Provider', exact=True).select_option('ollama')
        page.get_by_role('button', name='Apply filters').click()
        page.wait_for_function("app.data.rows.every(r=>r.provider==='ollama')")
        q = page.evaluate("calls.filter(x=>x.path.includes('/ai/usage')).at(-1).path")
        check('filters are sent as query parameters with a date range', 'provider=ollama' in q and 'from=' in q and 'to=' in q)
        check('local runtime calls cost 0', '0.00 USD' in page.locator('.stat', has_text='Estimated cost').inner_text())
        page.get_by_role('button', name='Clear', exact=True).click()
        page.wait_for_function("app.data.rows.length===15")
        page.locator('[data-k-date]').first.click()
        check('date filter opens the kit calendar', page.locator('.k-calendar, [role="grid"]').first.is_visible())
        page.keyboard.press('Escape')
        with page.expect_download() as dl:
            page.get_by_role('button', name='Export CSV').click()
        csv = Path(dl.value.path()).read_text(encoding='utf-8')
        check('CSV export has one header and every row', csv.splitlines()[0].startswith('occurredAt,projectName,actor') and len(csv.splitlines()) == 16)
        check('CSV neutralises spreadsheet formulas', "'=HYPERLINK" in csv)
        check('CSV quotes fields containing a carriage return', page.evaluate("__ns.usageCsv([{model: 'a' + String.fromCharCode(13) + 'b'}]).split(String.fromCharCode(10))[1].includes(String.fromCharCode(34) + 'a' + String.fromCharCode(13) + 'b' + String.fromCharCode(34))"))
        page.get_by_label('Input price per 1M tokens (USD)').fill('4')
        page.get_by_label('Output price per 1M tokens (USD)').fill('20')
        page.get_by_label('Source (pricing page URL)').fill('https://platform.claude.com/docs/en/about-claude/pricing')
        page.get_by_role('button', name='Save price').click()
        page.get_by_text('Price saved', exact=True).wait_for()
        check('price editor saves a per-model price with its source and shows the last-updated date',
              json.loads(page.evaluate("calls.filter(x=>x.path.endsWith('/ai/prices')&&x.method==='POST').at(-1).body")) == {'provider': 'anthropic', 'model': 'claude-opus-5-5', 'input': 4, 'output': 20, 'currency': 'USD', 'source': 'https://platform.claude.com/docs/en/about-claude/pricing'}
              and page.locator('table', has_text='Last updated').count() == 1)
        check('erased members appear as their pseudonym', page.get_by_text('Erased member 7f3a', exact=False).count() >= 1)
        page.screenshot(path=str(out / 'ai-usage-desktop.png'), full_page=True)
        for width in [360, 390, 768, 1440]:
            page.set_viewport_size({'width': width, 'height': 1000})
            check('no page overflow at ' + str(width), page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
            if width == 360: page.screenshot(path=str(out / 'ai-usage-mobile.png'), full_page=True)
        page.get_by_role('button', name='Switch to light theme').click()
        check('light theme has no page overflow', page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
        page.screenshot(path=str(out / 'ai-usage-mobile-light.png'), full_page=True)
        page.get_by_role('button', name='Switch to dark theme').click()
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.evaluate("role='VIEWER'")
        page.evaluate("app.load(org).then(()=>app.render())")
        page.get_by_text('Owners and admins only', exact=True).wait_for()
        check('a viewer sees no usage, cost or price data', page.locator('.stat').count() == 0 and page.locator('table').count() == 0)
        check('no uncaught browser JavaScript exceptions', not errors)
        browser.close()
    result = {'scope': 'offline exact-component/client, synthetic API/session and usage rows, no PostgreSQL or provider calls', 'passed': len(checks), 'checks': checks, 'errors': errors}
    (out / 'results.json').write_text(json.dumps(result, indent=2) + '\n'); print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
