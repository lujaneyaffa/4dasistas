import math,random,json,sys,zlib
from PIL import Image,ImageDraw
# ---- a brush pen: smooth hand-drawn lines with uneven pressure, a little wobble and tapered ends
def spline(p,closed=False,n=14):
    q=p[:]; out=[]; N=len(q)
    if len(q)==2 and not closed: return line(q)
    g=(lambda i:q[i%N]) if closed else (lambda i:q[max(0,min(N-1,i))])
    for i in range(N if closed else N-1):
        a,b,c,d=g(i-1),g(i),g(i+1),g(i+2)
        for k in range(n):
            t=k/n; out.append(tuple(.5*((2*b[j])+(-a[j]+c[j])*t+(2*a[j]-5*b[j]+4*c[j]-d[j])*t*t+(-a[j]+3*b[j]-3*c[j]+d[j])*t**3) for j in(0,1)))
    out.append(q[0] if closed else q[-1]); return out
def line(p):
    out=[]
    for a,b in zip(p,p[1:]):
        m=max(2,int(math.dist(a,b)/1.5))
        for k in range(m): out.append((a[0]+(b[0]-a[0])*k/m,a[1]+(b[1]-a[1])*k/m))
    out.append(p[-1]); return out
def ell(cx,cy,rx,ry,rot=0,a0=-100,sw=368,):
    r=math.radians(rot); o=[]; m=max(14,int((rx+ry)*abs(sw)/360*1.6))
    for k in range(m+1):
        a=math.radians(a0+sw*k/m); g=1+.03*(k/m-.5); x,y=rx*g*math.cos(a),ry*g*math.sin(a); o.append((cx+x*math.cos(r)-y*math.sin(r),cy+x*math.sin(r)+y*math.cos(r)))
    return o
STEP=2.5
def resample(p,step=None):
    step=step or STEP
    o=[p[0]]; acc=0
    for a,b in zip(p,p[1:]):
        d=math.dist(a,b)
        if d==0: continue
        pos=step-acc
        while pos<=d: o.append((a[0]+(b[0]-a[0])*pos/d,a[1]+(b[1]-a[1])*pos/d)); pos+=step
        acc=(acc+d)%step
    if math.dist(o[-1],p[-1])>.3: o.append(p[-1])
    return o
class N1:
    def __init__(s,rnd,f): s.v=[rnd.uniform(-1,1) for _ in range(600)]; s.f=f
    def __call__(s,x): x*=s.f; i=int(x); t=x-i; t=t*t*(3-2*t); return s.v[i%600]*(1-t)+s.v[(i+1)%600]*t
def brush(p,rnd,w=2.7,wob=.42,taper=True):
    p=resample(p); n=len(p)
    if n<2: return []
    nx,ny,nw=N1(rnd,.17),N1(rnd,.17),N1(rnd,.13); k0=rnd.random()*200
    q=[(x+nx(i+k0)*wob,y+ny(i+k0)*wob) for i,(x,y) in enumerate(p)]; L,R=[],[]
    for i,(x,y) in enumerate(q):
        a,b=q[max(0,i-1)],q[min(n-1,i+1)]; dx,dy=b[0]-a[0],b[1]-a[1]; h=math.hypot(dx,dy) or 1; dx/=h; dy/=h
        t=1.0
        if taper: e=min(i,n-1-i); t=min(1,.5+.5*e/3) if n>6 else .85
        ww=w*(1+.30*nw(i+k0)+.10*(dy))*t/2; L.append((x-dy*ww,y+dx*ww)); R.append((x+dy*ww,y-dx*ww))
    # rounded tips
    def cap(c,frm,to): 
        a0=math.atan2(frm[1]-c[1],frm[0]-c[0]); r=math.dist(frm,c); return [(c[0]+r*math.cos(a0-math.pi*k/4),c[1]+r*math.sin(a0-math.pi*k/4)) for k in(1,2,3)]
    return L+cap(q[-1],L[-1],R[-1])+R[::-1]+cap(q[0],R[0],L[0])
W=2.7
def s(*p,w=W): return('ink',spline(list(p)),w)
def c(*p,w=W): return('ink',spline(list(p),True),w)
def l(*p,w=W): return('ink',line(list(p)),w)
def e(cx,cy,rx,ry,rot=0,a0=-100,sw=368,w=W): return('ink',ell(cx,cy,rx,ry,rot,a0,sw),w)
def d(x,y,r=2): return('dot',[(x+r*(1+.12*math.sin(k*1.7+x))*math.cos(k*math.pi/5),y+r*(1+.12*math.cos(k*2.1+y))*math.sin(k*math.pi/5)) for k in range(10)],0)
def f(*p): return('bg',spline(list(p),True,8),0)
def fl(*p): return('bg',list(p),0)
def fe(cx,cy,rx,ry,rot=0): return('bg',ell(cx,cy,rx,ry,rot,0,360),0)
def rot(items,ang,cx=50,cy=50,sc=1,dx=0,dy=0):
    a=math.radians(ang); o=[]
    for k,p,w in items: o.append((k,[(cx+dx+sc*((x-cx)*math.cos(a)-(y-cy)*math.sin(a)),cy+dy+sc*((x-cx)*math.sin(a)+(y-cy)*math.cos(a))) for x,y in p],w))
    return o
def petals(cx,cy,r0,n,rx,ry,a0=0): return [e(cx+r0*math.cos(math.radians(a0+360*k/n)),cy+r0*math.sin(math.radians(a0+360*k/n)),rx,ry,a0+360*k/n,w=2.1) for k in range(n)]
def build(name,items):
    rnd=random.Random(zlib.crc32(name.encode())); o=[]
    for k,p,w in items:
        if k=='ink': o.append(('ink',brush(p,rnd,w)))
        else: o.append(('ink' if k=='dot' else 'bg',p))
    return o
def render(polys,bg,ink,size=300):
    S=size*3; im=Image.new('RGB',(S,S),'#fef7f4'); g=ImageDraw.Draw(im); g.ellipse((0,0,S-1,S-1),fill=bg)
    # nonzero fill: draw as union of quads
    for k,p in polys:
        if len(p)<3: continue
        P=[(x*S/100,y*S/100) for x,y in p]
        if k=='bg': g.polygon(P,fill=bg)
        else: nz(g,P,ink)
    return im.resize((size,size),Image.LANCZOS)
def nz(g,P,ink):
    n=len(P)
    if n<=12: g.polygon(P,fill=ink); return
    m=(n-6)//2; L=P[:m]; R=P[m+3:m+3+m][::-1]
    for i in range(m-1): g.polygon([L[i],L[i+1],R[i+1],R[i]],fill=ink,outline=ink)
    g.polygon([L[-1]]+P[m:m+3]+[R[-1]],fill=ink); g.polygon([R[0]]+P[m+3+m:]+[L[0]],fill=ink)
def path(p):
    q=[(round(x*10),round(y*10)) for x,y in p]; o=['M%d %d'%q[0]]; last=q[0]; rel=[]
    for x,y in q[1:]:
        if (x,y)==last: continue
        rel.append('%d %d'%(x-last[0],y-last[1])); last=(x,y)
    return o[0]+'l'+' '.join(rel).replace(' -','-')+'z'
def symbol(name,items):
    out=[]; cur=None
    for k,p in build(name,items):
        if len(p)<3: continue
        if cur and cur[0]==k=='ink': cur[1].append(path(p))
        else: cur=[k,[path(p)]]; out.append(cur)
    return '<symbol id="%s" viewBox="0 0 1000 1000">%s</symbol>'%(name,''.join('<path%s d="%s"/>'%('' if k=='ink' else ' style="fill:var(--ib,none)"',''.join(v)) for k,v in out))
