# Rebuild «حامي بارد» data: 3-model meaning similarity, strong spelling penalty, hand-written close-word lists first.
import json,numpy as np,glob,re,os,sys
D0=os.path.dirname(os.path.abspath(__file__)); os.chdir(D0)
P=0.30   # spelling (letter-pair) penalty, must match worker/src/ctx.js
K=2500
def norm(w):
    w=re.sub('[ً-ْـ]','',w.strip()); w=re.sub('[أإآ]','ا',w).replace('ى','ي').replace('ة','ه').replace('ؤ','و').replace('ئ','ي'); w=re.sub(r'\s+',' ',w)
    return w
def key(w):
    n=norm(w)
    if n.startswith('ال') and len(n)>=4: n=n[2:]
    return n
MODELS=['qwenI','bge','gemma']
V=[w for w in open('vocab0.txt').read().split('\n') if w]
E=np.concatenate([np.concatenate([np.load(f) for f in sorted(glob.glob(f'e/v0/{m}/*.npy'))]).astype(np.float32) for m in MODELS],axis=1)/np.sqrt(3)
assert E.shape[0]==len(V),(E.shape,len(V))
order=[w for w in open('secrets_order.txt').read().split('\n') if w]
# hand-written lists
CUR={}
for f in sorted(glob.glob('lists*.txt')):
    for line in open(f):
        if ':' not in line: continue
        s,rest=line.split(':',1); s=s.strip()
        items=[x.strip() for x in re.split('[،,]',rest) if re.fullmatch(r'[ء-ي]+( [ء-ي]+){0,2}',x.strip())]
        out=[];seen={key(s)}
        for x in items:
            if key(x) in seen: continue
            seen.add(key(x)); out.append(x)
        CUR[key(s)]=out
def parse(txt,secret):
    txt=re.sub(r'\d+[\.\-\)]','،',txt); out=[];seen={key(secret)}
    for it in re.split(r'[،,\n]',txt):
        w=it.strip().strip('.«»"\'- ')
        if not re.fullmatch(r'[ء-ي]{2,15}',w): continue
        if key(w) in seen: continue
        seen.add(key(w)); out.append(w)
        if len(out)>=45: break
    return out
LLM={key(os.path.basename(f)[:-4]):parse(open(f).read(),os.path.basename(f)[:-4]) for f in glob.glob('llm/*.txt')}
# extra words (in lists, missing in vocab) -> embed with the same models
vk={}
for i,w in enumerate(V): vk.setdefault(key(w),i)
extra=sorted({w for l in CUR.values() for w in l if key(w) not in vk})
os.makedirs('e/x',exist_ok=True)
cache=json.load(open('e/x/words.json')) if os.path.exists('e/x/words.json') else []
need=extra if cache!=extra else []
if need:
    open('e/x/need.txt','w').write('\n'.join(extra)); json.dump(extra,open('e/x/want.json','w'),ensure_ascii=False)
    print('NEED EMBED',len(need)); sys.exit(2)
if cache:
    Ex=np.concatenate([np.concatenate([np.load(f) for f in sorted(glob.glob(f'e/xw/{m}/*.npy'))]).astype(np.float32) for m in MODELS],axis=1)/np.sqrt(3)
    E=np.concatenate([E,Ex]); V=V+cache
# protected words: secrets + list words
prot={key(w) for w in order}|{key(w) for l in CUR.values() for w in l}
# drop duplicates by key and prefixed forms whose base is a more common word
first={}
for i,w in enumerate(V):
    k=key(w)
    if len(k)>=2 and k not in first: first[k]=i
OK2=set('ام يد حق حد حي ظل خط سن عم رب سر جد مر شك سم قط جل فك تل در صك لص دب فن طب جو حب دم فم اب اخ نص كف مد شق ود جن مخ بر شر غد حج حظ رز خس ضب حر كل صف زي بن طن سد نت جر خل زر ثم عز ضد كم شم رد قص فخ لب حل غل دف ري غش ذل رق صب جب بط قش شح نم'.split())
BAD=set(map(key,'سكس نيك كس عاهرة طيز زنا زب ساقطة مومس زانية زبه زبي شرموطة قحبة منيوك عرص لوطي متناك خول'.split()))
keep=[];dropped=0
for i,w in enumerate(V):
    k=key(w)
    if first.get(k)!=i: continue
    if k in BAD: dropped+=1; continue
    if k not in prot and ((norm(w).startswith('ال') and len(norm(w))<=3) or (len(k)<=2 and k not in OK2)): dropped+=1; continue
    if k not in prot:
        m=re.match(r'^(وال|بال|فال|كال|لل|و|ف|ب|ل|ك)(.+)$',norm(w))
        if m:
            b=key(m.group(2))
            if len(b)>=3 and b in first and first[b]<i: dropped+=1; continue
    keep.append(i)
E=E[keep];V=[V[i] for i in keep];KY=[key(w) for w in V];N=len(V);idx={k:i for i,k in enumerate(KY)}
print('vocab',N,'dropped prefixed',dropped,'curated',len(CUR),'extra',len(cache))
sec=[idx[key(w)] for w in order]
def bg(w): w='^'+w+'$'; return frozenset(w[k:k+2] for k in range(len(w)-1))
BG=[bg(k) for k in KY]
# letter-pair overlap via sparse matrix
allb=sorted({b for s in BG for b in s}); bi={b:j for j,b in enumerate(allb)}
import scipy.sparse as sp
rows=[i for i,s in enumerate(BG) for b in s]; cols=[bi[b] for s in BG for b in s]
M=sp.csr_matrix((np.ones(len(rows),dtype=np.float32),(rows,cols)),shape=(N,len(allb)))
sz=np.array([len(s) for s in BG],dtype=np.float32)
RANKS=list(range(1,301))+list(range(310,1501,10))+list(range(1600,N+1,100))
top=np.zeros((len(sec),K),dtype=np.uint16); thr=np.zeros((len(sec),len(RANKS)),dtype=np.float16)
report={}
Q=np.zeros((len(sec),E.shape[1]),dtype=np.float32)
for s,i in enumerate(sec):
    js=[idx[key(w)] for w in CUR.get(KY[i],[]) if key(w) in idx]
    q=E[i]+(0.5*E[js].mean(0) if js else 0); q=q/np.linalg.norm(q); Q[s]=q
    sims=E@q
    ov=np.asarray((M@M[i].T).todense()).ravel(); dice=2*ov/(sz+sz[i])
    base=sims-P*dice   # what /ctx/guess can compute for a new word
    if js:
        C=E@E[js].T; C.sort(1); kn=C[:,-5:].mean(1); sc=0.5*sims+0.5*kn-P*dice
    else: sc=base.copy()
    n=len(CUR.get(KY[i],[]))
    for pos,w in enumerate(CUR.get(KY[i],[])):
        j=idx.get(key(w))
        if j is not None and j!=i:
            b=1.0+0.35*(1-pos/n); sc[j]=sims[j]+b; base[j]=sims[j]+b
    sc[i]=1e4; base[i]=1e4
    o=np.argsort(-sc,kind='stable'); top[s]=o[:K]
    full=np.sort(base)[::-1].copy(); full[0]=60000.0
    thr[s]=np.array([full[min(r-1,N-1)] for r in RANKS],dtype=np.float16)
    report[V[i]]=[V[j] for j in o[1:61]]
json.dump(report,open('report4.json','w'),ensure_ascii=False,indent=0)
mu=E.mean(0);X=E-mu
U,Sv,Vt=np.linalg.svd(X[np.random.default_rng(1).choice(N,8000,replace=False)],full_matrices=False)
Dm=64;Pj=X@Vt[:Dm].T;q=np.clip(np.round(Pj/np.abs(Pj).max()*127),-127,127).astype(np.int8)
out='/home/user/diwania-plus/worker/src/ctx'
open(out+'/vocab.txt','w').write('\n'.join(V))
open(out+'/emb.bin','wb').write(np.array([N,Dm],dtype=np.int32).tobytes()+q.tobytes())
open(out+'/top.bin','wb').write(np.array([len(sec),K],dtype=np.uint16).tobytes()+top.tobytes())
open(out+'/sec.bin','wb').write(np.array([len(sec),E.shape[1]],dtype=np.int32).tobytes()+Q.astype(np.float16).tobytes())
open(out+'/thr.bin','wb').write(np.array([len(sec),len(RANKS)],dtype=np.int32).tobytes()+np.array(RANKS,dtype=np.int32).tobytes()+thr.tobytes())
print({f:os.path.getsize(out+'/'+f) for f in os.listdir(out)})
