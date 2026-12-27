import sys, os, re, numpy as np, xml.etree.ElementTree as ET
from PIL import Image
from numba import njit
from pathlib import Path, PureWindowsPath
def load_tex(p):
    b,_=os.path.splitext(p)
    d=os.path.dirname(p)
    names={f.lower():f for f in os.listdir(d)}
    for e in (os.path.splitext(p)[1],'.png','.dds','.tex'):
        f=names.get((os.path.basename(b)+e).lower())
        if f:
            try: return np.asarray(Image.open(os.path.join(d,f)).convert('RGBA')).astype(np.float32)/255
            except Exception as ex: print('tex fail',f,ex)
    print('missing',p); return None
def inside(root,base,name):
    # checked before touching the disk: resolving a UNC path already contacts its host
    w=PureWindowsPath(name)
    if w.drive or w.root or ':' in name: raise ValueError(f'texture path not allowed: {name}')
    p=(Path(base)/name.replace('\\','/')).resolve()
    if not p.is_relative_to(Path(root).resolve()): raise ValueError(f'texture outside the mod: {name}')
    return str(p)
def rot(r):
    x,y,z=np.radians(r); c,s=np.cos,np.sin
    X=np.array([[1,0,0],[0,c(x),-s(x)],[0,s(x),c(x)]]);Y=np.array([[c(y),0,s(y)],[0,1,0],[-s(y),0,c(y)]]);Z=np.array([[c(z),-s(z),0],[s(z),c(z),0],[0,0,1]])
    return Z@Y@X
@njit
def raster(P,N,UV,T,img,zb,idb,tex,col,mid,L,blend):
    H,W=zb.shape; th,tw=tex.shape[:2]
    for k in range(len(T)):
        a,b,c=T[k]; x0,y0,z0=P[a];x1,y1,z1=P[b];x2,y2,z2=P[c]
        d=(x1-x0)*(y2-y0)-(x2-x0)*(y1-y0)
        if abs(d)<1e-9: continue
        for y in range(max(0,int(min(y0,y1,y2))),min(H-1,int(max(y0,y1,y2))+1)+1):
            for x in range(max(0,int(min(x0,x1,x2))),min(W-1,int(max(x0,x1,x2))+1)+1):
                w1=((x-x0)*(y2-y0)-(x2-x0)*(y-y0))/d; w2=((x1-x0)*(y-y0)-(x-x0)*(y1-y0))/d; w0=1-w1-w2
                if w0<-1e-4 or w1<-1e-4 or w2<-1e-4: continue
                z=w0*z0+w1*z1+w2*z2
                if z>=zb[y,x]-(-0.002 if blend==2 else 0): continue
                u=w0*UV[a,0]+w1*UV[b,0]+w2*UV[c,0]; v=w0*UV[a,1]+w1*UV[b,1]+w2*UV[c,1]
                t=tex[int((1-v)%1*th)%th,int(u%1*tw)%tw]
                al=t[3] if blend else 1.0
                if al<0.02: continue
                n=w0*N[a]+w1*N[b]+w2*N[c]; q=np.sqrt((n*n).sum())+1e-9
                s=0.45+0.6*abs((n*L).sum()/q)
                for i in range(3): img[y,x,i]=img[y,x,i]*(1-al)+min(1.,t[i]*col[i]*s)*al
                if al>0.5: zb[y,x]=z; idb[y,x]=mid
def main(i3d,out,az=60,el=15,W=1400,H=900,zoom=1.0,modroot=None,cx=None):
    root=ET.parse(i3d).getroot(); base=os.path.dirname(os.path.abspath(i3d)); modroot=modroot or os.path.join(base,'..','..')
    files={f.get('fileId'):f.get('filename') for f in root.iter('File')}
    mats={}; cache={}
    for m in root.iter('Material'):
        t=m.find('Texture'); c=[float(q) for q in (m.get('diffuseColor') or '1 1 1 1').split()]
        T=None
        if t is not None:
            p=inside(modroot,base,files[t.get('fileId')])
            if p not in cache: cache[p]=load_tex(p)
            T=cache[p]
        emis=m.find('Emissivemap') is not None
        mats[m.get('materialId')]=(T,np.array(c[:3]),m.get('alphaBlending')=='true',emis,m.get('name'))
    sh={}
    for s in root.iter('IndexedTriangleSet'):
        V=s.find('Vertices'); f=lambda k,n:np.array([[float(q) for q in (v.get(k) or ' '.join(['0']*n)).split()][:n] for v in V])
        T=np.array([[int(q) for q in t.get('vi').split()] for t in s.find('Triangles')])
        # raster() is compiled without bounds checks
        if T.size and (T.ndim!=2 or T.shape[1]!=3 or T.min()<0 or T.max()>=len(V)): raise ValueError(f"bad triangles in shape {s.get('shapeId')}")
        subs=s.find('Subsets')
        sub=[(int(q.get('firstIndex')),int(q.get('numIndices'))) for q in subs] if subs is not None else [(0,len(T)*3)]
        P,N,UV=f('p',3),f('n',3),f('t0',2)
        if len(V) and not (P.shape==N.shape==(len(V),3) and UV.shape==(len(V),2)): raise ValueError(f"bad vertices in shape {s.get('shapeId')}")
        sh[s.get('shapeId')]=(P,N,UV,T,sub)
    items=[]
    def walk(e,M):
        g=lambda k,d:np.array([float(q) for q in (e.get(k) or d).split()])
        A=np.eye(4); A[:3,:3]=rot(g('rotation','0 0 0'))@np.diag(g('scale','1 1 1')); A[:3,3]=g('translation','0 0 0'); M=M@A
        if e.get('visibility')=='false': return
        if e.tag=='Shape' and e.get('nonRenderable')!='true' and e.get('shapeId') in sh:
            items.append((e.get('name'),e.get('shapeId'),(e.get('materialIds') or '').replace(',',' ').split(),M,e.get('nodeId')))
        for c in e: walk(c,M)
    for c in root.find('Scene'): walk(c,np.eye(4))
    a,b=np.radians([az,el]); fwd=-np.array([np.sin(a)*np.cos(b),np.sin(b),np.cos(a)*np.cos(b)]); r=np.cross(fwd,[0,1,0]); r/=np.linalg.norm(r); up=np.cross(r,fwd); R=np.array([r,up,fwd])
    ps=np.concatenate([(M[:3,:3]@sh[s][0].T).T+M[:3,3] for _,s,_,M,_ in items if s!='1'])
    lo,hi=np.percentile(ps,[1,99],axis=0); ctr=(lo+hi)/2 if cx is None else np.array(cx); sc=W/9*zoom
    img=np.full((H,W,3),[.72,.78,.86],np.float32).copy(); zb=np.full((H,W),1e9); idb=np.zeros((H,W),np.int64); L=-fwd*.6+up*.7+r*.3; L/=np.linalg.norm(L)
    ww=np.ones((2,2,4),np.float32); info=[]
    for ps_ in (0,1):
      for n,s,mi,M,nid in items:
        P,N,UV,T,sub=sh[s]; p=((M[:3,:3]@P.T).T+M[:3,3]-ctr)@R.T; p=np.stack([W/2+p[:,0]*sc,H/2-p[:,1]*sc,p[:,2]],1); nn=(np.linalg.inv(M[:3,:3]).T@N.T).T
        for j,(fi,ni) in enumerate(sub):
            m=mats.get(mi[min(j,len(mi)-1)]) if mi else None
            if m is None or m[3]: continue
            tex=m[0] if m[0] is not None else ww; hasal=tex[...,3].min()<.9
            # window glass etc. is drawn last so it blends over the interior
            late=m[2] or ('ad1x1' in m[4] or 'acmat' in m[4] or 'decal' in m[4])
            if late!=bool(ps_): continue
            info.append((n,s,mi,nid)); 
            raster(p,nn,UV,T[fi//3:(fi+ni)//3],img,zb,idb,tex,m[1],int(nid),L,(2 if late else 1) if hasal and late else 0)
    Image.fromarray((img*255).clip(0,255).astype(np.uint8)).save(out)
    return idb,items,sh,mats
if __name__=='__main__':
    kw=dict(q.split('=') for q in sys.argv[3:]); 
    main(sys.argv[1],sys.argv[2],**{k:(int(v) if k in 'WH' else [float(z) for z in v.split(',')] if k=='cx' else float(v)) for k,v in kw.items()})
