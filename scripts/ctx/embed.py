import json,numpy as np,subprocess,os,time,sys
from concurrent.futures import ThreadPoolExecutor
D=os.path.dirname(os.path.abspath(__file__)); K=open(D+'/key').read().strip()
V=[w for w in open(sys.argv[1]).read().split('\n') if w]; tag=sys.argv[2]
CFG={'qwenI':('@cf/qwen/qwen3-embedding-0.6b','Instruct: Given an Arabic word, retrieve words related in meaning\nQuery: {}'),'bge':('@cf/baai/bge-m3','{}'),'gemma':('@cf/google/embeddinggemma-300m','{}')}
B=300
def job(a):
    name,i=a; m,t=CFG[name]; f=f'{D}/e/{tag}/{name}/{i:06d}.npy'
    if os.path.exists(f): return 'skip'
    for k in range(6):
        r=subprocess.run(['curl','-s','--max-time','150','-X','POST','https://diwaniyaplus.com/api/tmp-embed-'+K,'-H','content-type: application/json','--data-binary','@-'],input=json.dumps({'model':m,'words':[t.format(w) for w in V[i:i+B]]},ensure_ascii=False),capture_output=True,text=True)
        try:
            v=np.array(json.loads(r.stdout),dtype=np.float32); assert v.shape[0]==len(V[i:i+B]); break
        except Exception: v=None; time.sleep(4*(k+1))
    if v is None: return 'FAIL %s %d %s'%(name,i,r.stdout[:100])
    v/=np.linalg.norm(v,axis=1,keepdims=True); np.save(f,v.astype(np.float16)); return 'ok'
for n in CFG: os.makedirs(f'{D}/e/{tag}/{n}',exist_ok=True)
jobs=[(n,i) for n in CFG for i in range(0,len(V),B)]
with ThreadPoolExecutor(6) as ex:
    res=list(ex.map(job,jobs))
print({x:res.count(x) for x in set(r if not r.startswith('FAIL') else 'FAIL' for r in res)}, [r for r in res if r.startswith('FAIL')][:3])
