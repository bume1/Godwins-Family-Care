# Builds website/ in the repo from the captured live pages + backup.
import json,re,os,sys,html
S='/tmp/claude-0/-home-user/c249fb35-fe70-56dc-8754-92e44cf33e66/scratchpad'
R='/home/user/godwins-family-care/website'
d=json.load(open(S+'/site.json'))
extra=json.load(open(S+'/extra.json')) if os.path.exists(S+'/extra.json') else {}
ORIGIN='https://godwinsfamilycarellc.com'
APP='https://app.godwinsfamilycarellc.com'
# old path -> new path (pages we serve)
PAGES={
 '/':'/','/about/':'/about','/services/':'/services','/careers/':'/careers',
 '/careers/nurse-practitioner/':'/careers/nurse-practitioner',
 '/careers/pca-experienced/':'/careers/pca-experienced',
 '/careers/pca-student/':'/careers/pca-student',
 '/collaborating-physician/':'/careers/collaborating-physician',
 '/lpn/':'/careers/lpn',
 '/nurse-practitioner-behavioral/':'/careers/nurse-practitioner-behavioral',
 '/business-development-reps/':'/careers/community-care-liaison',
 '/caregiver-application/':'/careers/apply',
 '/career-fair/':'/careers/career-fair',
 '/home-health-vs-home-care-vs-house-calls/':'/home-health-vs-home-care-vs-house-calls',
 '/contact/':'/contact','/visit-request-form/':'/visit-request',
 '/privacy-policy/':'/privacy-policy','/blog/':'/blog',
 '/closing-the-caregiving-gap-why-were-investing-in-the-next-generation-of-caregivers/':'/blog/closing-the-caregiving-gap-why-were-investing-in-the-next-generation-of-caregivers',
}
# Extra old links -> new targets (beyond PAGES)
LINKMAP={
 '/how-it-works':'/#how-it-works',
 '/assessment-and-intake-form':APP+'/assessment','/free-assessment':APP+'/assessment',
 '/careers/pca-students':'/careers/pca-student','/careers/pca-non-students':'/careers/pca-experienced',
 '/careers/lpn':'/careers/lpn','/careers/collaborating-physician':'/careers/collaborating-physician',
 '/careers/nurse-practitioner-behavioral':'/careers/nurse-practitioner-behavioral',
 '/the-homecare-industry-trends':'/blog',
}
def norm(p):
  p=p.split('?')[0]
  if len(p)>1: p=p.rstrip('/')
  return p or '/'
PM={norm(k):v for k,v in PAGES.items()}
def target(path):
  frag=''
  if '#' in path: path,frag=path.split('#',1); frag='#'+frag
  n=norm(path)
  if n in PM: t=PM[n]
  elif n in LINKMAP: t=LINKMAP[n]
  else: return None
  if '#' in t: return t
  return t+frag

def decode_cf(hexs):
  k=int(hexs[:2],16); return ''.join(chr(int(hexs[i:i+2],16)^k) for i in range(2,len(hexs),2))

def fix(h,newpath):
  # theme placeholder tag manager (never configured; throws on the live site)
  h=re.sub(r'<script>\(function\(w,d,s,l,i\)\{\.\.\.\}\)\([^<]*GTM-XXXXXXX[^<]*</script>','',h)
  h=re.sub(r'<noscript><iframe src="https://www\.googletagmanager\.com/ns\.html\?id=GTM-XXXXXXX"[^<]*</iframe></noscript>','',h)
  # wordpress emoji loader (its script lives on WordPress, not here)
  h=re.sub(r'<script id="wp-emoji-settings" type="application/json">[\s\S]*?</script>','',h)
  h=re.sub(r'<script type="module">\s*/\*! This file is auto-generated \*/[\s\S]*?wp-emoji-settings[\s\S]*?</script>','',h)
  h=re.sub(r'<script[^>]*>(?:(?!</script>)[\s\S])*?script#wp-emoji-settings[\s\S]*?</script>','',h)
  # cloudflare font rewrite -> google fonts
  first=[True]
  def gf(m):
    if first[0]:
      first[0]=False
      return ('<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>'
              '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,400;0,500;0,600;0,700;1,400;1,500;1,600&family=DM+Sans:wght@300;400;500;600;700&display=swap">')
    return ''
  h=re.sub(r'<style type="text/css">@font-face[\s\S]*?</style>',gf,h)
  # downtime notice
  h=re.sub(r'<!-- GFC downtime notice \(start\)[\s\S]*?<!-- GFC downtime notice \(end\) -->','',h)
  # cloudflare email protection
  h=re.sub(r'<a([^>]*?)href="/cdn-cgi/l/email-protection#([0-9a-f]+)"',lambda m:'<a%shref="mailto:%s"'%(m.group(1),decode_cf(m.group(2))),h)
  h=re.sub(r'<a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="([0-9a-f]+)">\[email&#160;protected\]</a>',lambda m:'<a href="mailto:%s">%s</a>'%(decode_cf(m.group(1)),html.escape(decode_cf(m.group(1)))),h)
  h=re.sub(r'<span class="__cf_email__" data-cfemail="([0-9a-f]+)">\[email&#160;protected\]</span>',lambda m:html.escape(decode_cf(m.group(1))),h)
  h=re.sub(r'<script[^>]*cdn-cgi/scripts[^>]*></script>','',h)
  h=re.sub(r'<script>\(function\(\)\{function c\(\)\{var b=a\.contentDocument[\s\S]*?</script>','',h)
  # WP-only head links
  h=re.sub(r'<link[^>]+(?:wp-json|xmlrpc\.php|/feed/|EditURI|oembed|rel=["\']shortlink)[^>]*>\s*','',h)
  # phone + gmail (owner-approved correction 2026-11-29)
  h=h.replace('(205) 567-5855','(404) 913-6705').replace('2055675855','4049136705').replace('205-567-5855','404-913-6705')
  h=h.replace('godwinsfamilycarellc@gmail.com','info@godwinsfamilycarellc.com')
  h=re.sub(r'@godwinsfamilycare\.com','@godwinsfamilycarellc.com',h)
  # absolute asset urls -> root relative
  h=h.replace(ORIGIN+'/wp-content/','/wp-content/').replace(ORIGIN+'/wp-includes/','/wp-includes/')
  h=h.replace(ORIGIN.replace('/','\\/')+'\\/wp-content\\/','\\/wp-content\\/').replace(ORIGIN.replace('/','\\/')+'\\/wp-includes\\/','\\/wp-includes\\/')
  # page links
  def rl(m):
    attr,q,url=m.group(1),m.group(2),m.group(3)
    path=url[len(ORIGIN):] if url.startswith(ORIGIN) else url
    if not path.startswith('/') or path.startswith('/wp-') or path.startswith('//'): 
      return m.group(0)
    t=target(path or '/')
    if t is None: return m.group(0)
    return '%s=%s%s%s'%(attr,q,t,q)
  h=re.sub(r'(href)=(["\'])((?:https://godwinsfamilycarellc\.com)?/[^"\']*)\2',rl,h)
  # canonical / og:url to new path
  h=re.sub(r'(<link rel="canonical" href=")[^"]*(")',lambda m:m.group(1)+ORIGIN+newpath+m.group(2),h)
  h=re.sub(r'(<meta property="og:url" content=")[^"]*(")',lambda m:m.group(1)+ORIGIN+newpath+m.group(2),h)
  # remaining bare origin page links (e.g. JSON-LD) -> leave; plain origin root
  return h

CONTACT_JS='''<script>(function(){var f=document.querySelector('form.wpcf7-form');if(!f)return;var out=f.querySelector('.wpcf7-response-output');
var hp=document.createElement('input');hp.type='text';hp.name='website';hp.tabIndex=-1;hp.autocomplete='off';hp.style.cssText='position:absolute;left:-9999px';f.appendChild(hp);
f.addEventListener('submit',function(e){e.preventDefault();var v=function(n){var el=f.querySelector('[name="'+n+'"]');return el?el.value:'';};
var btn=f.querySelector('[type=submit]');btn.disabled=true;out.removeAttribute('aria-hidden');out.style.display='block';out.textContent='Sending...';
fetch('/api/website/contact',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:v('your-name'),email:v('your-email'),phone:v('your-phone'),subject:v('your-subject'),message:v('your-message'),website:hp.value})})
.then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j};});}).then(function(x){out.textContent=x.ok?x.j.message:(x.j.error||'Something went wrong. Please call (404) 913-6705.');if(x.ok)f.reset();})
.catch(function(){out.textContent='Something went wrong. Please call (404) 913-6705.';}).then(function(){btn.disabled=false;});});})();</script>'''

# Pages whose custom PHP template was missing on the live server, so they
# rendered title-only. Their bodies come from the backup's theme templates.
TEMPLATE_FOR={
  '/lpn/':'page-careers-lpn.php',
  '/nurse-practitioner-behavioral/':'page-careers-np-behavioral.php',
  '/business-development-reps/':'page-careers-sales-rep-CCL.php',
  '/collaborating-physician/':'page-careers-md-collaborating.php',
  '/caregiver-application/':'template-gfc-caregiver-application.php',
}
def fill_from_template(h,tpl):
  t=open(S+'/wp/theme/'+tpl).read()
  if 'get_header()' in t:
    t=re.sub(r'^\s*<\?php[\s\S]*?\?>','',t,count=1)
    t=re.sub(r'<\?php\s*get_footer\(\);\s*\?>\s*$','',t)
  else:
    # a standalone document: keep its styles and body, inside the site chrome
    title=re.search(r'<title>([\s\S]*?)</title>',t).group(1)
    styles=''.join(re.findall(r'<style[\s\S]*?</style>',t.split('</head>')[0]))
    body=re.search(r'<body[^>]*>([\s\S]*)</body>',t).group(1)
    cls=re.search(r'<body[^>]*class="([^"]*)"',t)
    t=styles+'<div class="%s">'%(cls.group(1) if cls else '')+body+'</div>'
    h=re.sub(r'<title>[\s\S]*?</title>','<title>%s</title>'%title,h,count=1)
  assert '<?php' not in t and '<?=' not in t, tpl
  new_main='<main id="content" class="site-main">'+t+'</main>'
  h2,n=re.subn(r'<main id="content"[\s\S]*?</main>',lambda m:new_main,h,count=1)
  assert n==1, tpl
  return h2

os.makedirs(R+'/pages',exist_ok=True)
manifest={}
for old,new in PAGES.items():
  h=d['pages'][old]
  if old in TEMPLATE_FOR:
    h=fill_from_template(h,TEMPLATE_FOR[old])
  h=fix(h,new)
  if old=='/contact/':
    h=h.replace('action="/contact/#wpcf7-f450-p443-o1"','action="/api/website/contact"')
    h=h.replace('</body>',CONTACT_JS+'\n</body>')
    # Contact Form 7's own script posts to WordPress; the handler above replaces it.
    h=re.sub(r'<script id="swv-js"[^>]*></script>','',h)
    h=re.sub(r'<script id="contact-form-7-js-before">[\s\S]*?</script>','',h)
    h=re.sub(r'<script id="contact-form-7-js"[^>]*></script>','',h)
    h=re.sub(r'<script id="googlesitekit-events-provider-contact-form-7-js"[^>]*></script>','',h)
    assert 'action="/api/website/contact"' in h
  name=('home' if new=='/' else new.strip('/').replace('/','__'))+'.html'
  open(R+'/pages/'+name,'w').write(h)
  manifest[new]=name
json.dump(manifest,open(R+'/pages/index.json','w'),indent=1,sort_keys=True)
# static assets
n=0
assets=dict(d['assets']); assets.update(extra.get('assets',{}))
for u,t in assets.items():
  if t is None: continue
  p=u[len(ORIGIN):] if u.startswith(ORIGIN) else u
  p=p.split('?')[0]
  if not (p.startswith('/wp-content/') or p.startswith('/wp-includes/')): continue
  t=t.replace(ORIGIN+'/wp-content/','/wp-content/').replace(ORIGIN+'/wp-includes/','/wp-includes/')
  t=t.replace(ORIGIN.replace('/','\\/')+'\\/wp-','\\/wp-')
  fp=R+'/static'+p; os.makedirs(os.path.dirname(fp),exist_ok=True); open(fp,'w').write(t); n+=1
# media manifest: every uploads file referenced by pages or css
media=set()
for fn in os.listdir(R+'/pages'):
  if not fn.endswith('.html'): continue
  for m in re.findall(r'/wp-content/uploads/[^\'"\s)?,\\]+',open(R+'/pages/'+fn).read()):
    if not re.search(r'\.(css|js)$',m): media.add(m)
for root,_,fs in os.walk(R+'/static'):
  for f in fs:
    if f.endswith('.css'):
      for m in re.findall(r'url\(\s*[\'"]?([^\'")]+)',open(os.path.join(root,f)).read()):
        if '/wp-content/uploads/' in m: media.add(m[m.find('/wp-content/'):].split('?')[0])
media={m for m in media if '*' not in m}
open(R+'/media-manifest.txt','w').write('\n'.join(sorted(media))+'\n')
print('pages',len(manifest),'assets',n,'media',len(media))
# add lazily loaded resources and the backup's own upload list
for r in extra.get('resources',[]):
  if not re.search(r'\.(css|js)$',r): media.add(r)
for line in open(S+'/wp/media.txt'):
  line=line.strip()
  if line and '*' not in line and not line.startswith('elementor/'): media.add('/wp-content/uploads/'+line)
media={m for m in media if '*' not in m}
open(R+'/media-manifest.txt','w').write('\n'.join(sorted(media))+'\n')
print('media total',len(media))
