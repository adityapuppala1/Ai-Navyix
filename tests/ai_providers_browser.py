"""Offline exact-component checks for the AI providers (bring your own key) screen with synthetic API/session data.

No PostgreSQL, identity provider or provider API: the server's catalogue, credential and connection-test responses
are simulated so the setup flow (grid -> provider-specific form -> test -> model -> save), key masking, management
dialogs and refusal states can be checked. Real behaviour is covered by packages/server/test/ai-byok*.test.mjs,
the integration lab live SQL tests and the connected lab (local mock provider only).
"""
from pathlib import Path
import argparse, json
from playwright.sync_api import sync_playwright
from browser_path import launch
import a11y
from offline_bundle import bundle, inject_css

SECRET = 'sk-synthetic-not-a-real-key-WXYZ'


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--artifacts', default='test-results/ai-providers'); parser.add_argument('--offline', action='store_true')
    args = parser.parse_args()
    out = Path(args.artifacts); out.mkdir(parents=True, exist_ok=True); checks = []; errors = []

    def check(label, value):
        assert value, label
        checks.append(label)
        a11y.after_check(page, 'ai_providers_browser', label)
    with sync_playwright() as p:
        browser = launch(p)
        page = browser.new_page(viewport={'width': 1440, 'height': 1100}, reduced_motion='reduce')
        page.on('pageerror', lambda e: errors.append(str(e))); page.set_default_timeout(5000)
        page.set_content('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>AI providers</title></head><body style="margin:0;background:#071320"></body></html>')
        page.add_script_tag(content='''
        window.id=n=>{let x=(n*2654435761+97)%2147483647;const h=()=>{x=(x*48271)%2147483647;return x.toString(16).padStart(8,'0')};const a=(0x4a1c0000+n).toString(16),b=h(),c=h(),d=h();h();return a+'-'+b.slice(0,4)+'-4'+b.slice(4,7)+'-'+'89ab'[parseInt(c[0],16)%4]+c.slice(1,4)+'-'+d+c.slice(4,8)};window.counter=100;crypto.randomUUID=()=>id(counter++);
        window.calls=[];window.org=id(1);window.role='OWNER';window.creds=[];window.testOk=true;window.keysEnabled=true;
        const providers=[
          {id:'anthropic',name:'Anthropic',local:false,auth:'x-api-key header',docs:'https://platform.claude.com/docs/en/api/messages',fields:['apiKey'],defaultModel:'claude-opus-5-5',pricedModels:['claude-opus-5-5']},
          {id:'azure-openai',name:'Azure OpenAI',local:false,auth:'api-key header',docs:'https://learn.microsoft.com/',fields:['apiKey','resource','deployment','apiVersion'],pricedModels:[]},
          {id:'groq',name:'Groq',local:false,auth:'Authorization: Bearer',docs:'https://console.groq.com/docs/api-reference',fields:['apiKey'],pricedModels:[]},
          {id:'ollama',name:'Ollama (local)',local:true,auth:'none (local)',docs:'https://github.com/ollama/ollama',fields:['baseUrl'],pricedModels:[]}];
        window.fetch=async(path,init={})=>{
          const method=init.method||'GET',key=init.headers?.['idempotency-key'],body=init.body?JSON.parse(init.body):null;calls.push({path,method,body:init.body,key});
          if(path.endsWith('/session'))return Response.json({authenticated:true,csrfToken:'synthetic-csrf',expiresAt:new Date(Date.now()+3600000).toISOString()});
          if(path.endsWith('/logout'))return Response.json({signedOut:true});
          if(path.includes('/me/organizations'))return Response.json({organizations:[{id:org,name:'Navyix Engineering',role}],next:null});
          if(path.endsWith('/ai/catalogue'))return Response.json({providers,notBuilt:[{id:'bedrock',name:'Amazon Bedrock',reason:'needs SigV4'}],keysEnabled,localEndpoints:[],
            keysHint:keysEnabled?null:'Organization provider keys are off. Set NAVYIX_AI_KEY_ENCRYPTION_KEY on the API server.',localEndpointsHint:'Local runtimes are off. Set NAVYIX_AI_LOCAL_ENDPOINTS on the API server.'});
          if(path.endsWith('/ai/credentials')&&method==='GET'){if(role==='VIEWER')return Response.json({error:{code:'ROLE_FORBIDDEN',message:'Only organization owners and admins can manage AI providers.'}},{status:403});
            return Response.json({orgId:org,actorRole:role,credentials:creds});}
          if(path.endsWith('/ai/credentials')&&method==='POST'){const c={id:id(40+creds.length),provider:body.provider,label:body.label,settings:body.settings,keyHint:body.apiKey?'••••'+body.apiKey.slice(-4):null,hasKey:Boolean(body.apiKey),state:'active',createdAt:new Date().toISOString(),rotatedAt:null,createdBy:'priya.raman@northwind.example'};
            creds.unshift(c);return Response.json({credentialId:c.id,provider:c.provider,label:c.label,state:'active',keyHint:c.keyHint,requestId:key},{status:201});}
          const m=/credentials\\/([^/]+)\\/(rotate|disable|enable|delete|test|model)$/.exec(path);
          if(m){const c=creds.find(x=>x.id===m[1]);
            if(m[2]==='test')return Response.json(testOk?{ok:true,status:200,latencyMs:42,requestId:'req_synthetic',models:[{id:'claude-opus-5-5',name:'Claude Opus 5.5',contextWindow:1000000},{id:'claude-haiku-5-5',name:'Claude Haiku 5.5',contextWindow:1000000}]}
              :{ok:false,status:401,latencyMs:30,code:'PROVIDER_AUTH',message:'The provider rejected the configured credentials.',providerMessage:'invalid x-api-key',models:[]});
            if(m[2]==='model')c.settings={...c.settings,defaultModel:body.model};
            if(m[2]==='rotate'){c.keyHint='••••'+body.apiKey.slice(-4);c.rotatedAt=new Date().toISOString();}
            if(m[2]==='disable')c.state='disabled';if(m[2]==='enable')c.state='active';if(m[2]==='delete')creds.splice(creds.indexOf(c),1);
            return Response.json({credentialId:c.id,state:c.state,keyHint:c.keyHint,requestId:key});}
          return Response.json({error:{code:'NOT_FOUND',message:'unknown'}},{status:404});
        };''')
        page.add_script_tag(content=bundle(['apps/web/workbench/ui-kit.mjs', 'apps/web/workbench/releases.mjs', 'apps/web/workbench/screen.mjs', 'packages/browser-session/src/client.mjs', 'packages/browser-session/src/ai-client.mjs',
                                            'apps/web/workbench/provider-logos.mjs', 'apps/web/workbench/ai-providers.mjs']))
        page.evaluate("()=>{window.app=document.createElement('navyix-ai-providers');document.body.append(app);}")
        inject_css(page, 'navyix-ai-providers', 'ui-kit.css', 'screen.css', 'ai-providers.css')
        page.get_by_text('No provider keys yet', exact=True).wait_for()
        check('provider grid shows logos and monograms', page.locator('.tile .logo svg').count() >= 1 and page.locator('.tile .logo.mono').count() >= 1)
        check('local runtimes are disabled with the operator hint when no allowlist is set', page.get_by_text('Set NAVYIX_AI_LOCAL_ENDPOINTS', exact=False).is_visible() and page.locator('[data-provider="ollama"]').is_disabled())
        check('providers that are not built are listed', page.get_by_text('Amazon Bedrock', exact=False).is_visible())
        page.locator('[data-provider="azure-openai"]').click()
        check('Azure form asks for endpoint, deployment and API version', page.get_by_label('Resource endpoint').is_visible() and page.get_by_label('Deployment name').is_visible() and page.get_by_label('API version').input_value() == 'v1')
        page.get_by_role('button', name='Cancel', exact=True).click()
        page.locator('[data-provider="anthropic"]').click()
        check('Anthropic form asks only for a label and an API key', page.get_by_label('Resource endpoint').count() == 0 and page.get_by_label('API key').get_attribute('type') == 'password')
        page.get_by_label('API key').fill(SECRET)
        page.get_by_role('button', name='Save and test connection').click()
        page.get_by_label('3. Pick the default model').wait_for()
        sent = json.loads(page.evaluate("calls.find(x=>x.method==='POST'&&x.path.endsWith('/ai/credentials')).body"))
        check('the key is sent once on create with the provider id', sent == {'provider': 'anthropic', 'label': 'Anthropic', 'settings': {}, 'apiKey': SECRET})
        check('connection test shows HTTP status, latency and request id', page.get_by_text('42 ms', exact=False).is_visible() and page.get_by_text('req_synthetic', exact=True).is_visible())
        check('the key is never rendered back: only the masked hint', SECRET not in page.evaluate('app.shadowRoot.innerHTML') and page.locator('code', has_text='••••WXYZ').count() == 1)
        page.get_by_label('3. Pick the default model').select_option('claude-haiku-5-5')
        page.get_by_role('button', name='Save provider').click()
        page.get_by_text('Provider ready', exact=True).wait_for()
        check('the picked model is saved for the credential', json.loads(page.evaluate("calls.filter(x=>x.path.endsWith('/model')).at(-1).body")) == {'model': 'claude-haiku-5-5'})
        check('the provider is ready but no approval or run was created', page.evaluate("!calls.some(x=>x.path.includes('/approvals')||x.path.includes('/runs'))"))
        page.evaluate('testOk=false')
        page.get_by_role('button', name='Test', exact=True).click()
        page.get_by_text('Connection failed', exact=True).wait_for()
        check('a failed test shows the status code and the sanitised provider text', page.get_by_text('Provider said: invalid x-api-key', exact=True).is_visible())
        page.get_by_role('button', name='Rotate', exact=True).click()
        page.get_by_label('New API key').fill('sk-rotated-synthetic-key-9876')
        page.get_by_role('button', name='Rotate key', exact=True).click()
        page.get_by_text('Key rotated', exact=True).wait_for()
        check('rotation shows only the new masked hint', page.locator('code', has_text='••••9876').count() == 1 and 'sk-rotated' not in page.evaluate('app.shadowRoot.innerHTML'))
        page.get_by_role('button', name='Disable', exact=True).click()
        page.get_by_role('button', name='Disable key', exact=True).click()
        page.get_by_text('Key disabled', exact=True).wait_for()
        check('disable is confirmed and shown', page.locator('.k-badge', has_text='disabled').count() == 1 and page.get_by_role('button', name='Test', exact=True).is_disabled())
        page.get_by_role('button', name='Delete', exact=True).click()
        page.get_by_role('button', name='Cancel', exact=True).click()
        check('cancelling the delete dialog keeps the key', page.evaluate('creds.length') == 1)
        page.get_by_role('button', name='Delete', exact=True).click()
        page.get_by_role('button', name='Delete key', exact=True).click()
        page.get_by_text('No provider keys yet', exact=True).wait_for()
        check('delete removes the key from the list', page.evaluate('creds.length') == 0)
        page.screenshot(path=str(out / 'ai-providers-desktop.png'), full_page=True)
        for width in [360, 390, 768, 1440]:
            page.set_viewport_size({'width': width, 'height': 1000})
            check('no page overflow at ' + str(width), page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
            if width == 360: page.screenshot(path=str(out / 'ai-providers-mobile.png'), full_page=True)
        page.get_by_role('button', name='Switch to light theme').click()
        check('light theme has no page overflow', page.evaluate('document.documentElement.scrollWidth<=innerWidth'))
        page.screenshot(path=str(out / 'ai-providers-mobile-light.png'), full_page=True)
        page.get_by_role('button', name='Switch to dark theme').click()
        page.set_viewport_size({'width': 1440, 'height': 1000})
        page.evaluate("role='VIEWER'")
        page.evaluate("app.load(org).then(()=>app.render())")
        page.get_by_text('Owners and admins only', exact=True).wait_for()
        check('a viewer sees no keys and no setup form', page.locator('.tile').count() == 0 and page.locator('table').count() == 0)
        page.evaluate("role='OWNER';keysEnabled=false")
        page.evaluate("app.load(org).then(()=>app.render())")
        page.get_by_text('Organization keys are off on this server', exact=True).wait_for()
        check('a server without the master key explains what the operator must set', page.get_by_text('NAVYIX_AI_KEY_ENCRYPTION_KEY', exact=False).is_visible())
        check('no key or prompt text travels in a URL', page.evaluate("calls.every(x=>!x.path.includes('sk-'))"))
        check('no uncaught browser JavaScript exceptions', not errors)
        browser.close()
    result = {'scope': 'offline exact-component/client, synthetic API/session, no PostgreSQL or provider calls', 'passed': len(checks), 'checks': checks, 'errors': errors}
    (out / 'results.json').write_text(json.dumps(result, indent=2) + '\n'); print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
