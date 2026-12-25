
"""Hyper Puck's table, mallet, puck and overhead arch: brushed-metal PBR textures and baked ambient occlusion.

Run from the repo root:  blender -b -P tools/blender/build_hyper_puck.py
"""
import bpy, bmesh, math, os
import numpy as np
from mathutils import Vector

OUT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','..','client','assets','models')
TMP='/tmp/hyper-puck-textures'
os.makedirs(TMP,exist_ok=True)

def srgb(h):
    h=h.lstrip('#')
    f=lambda c: c/12.92 if c<=0.04045 else ((c+0.055)/1.055)**2.4
    return tuple(f(int(h[i:i+2],16)/255) for i in (0,2,4))+(1,)

def mat(name, base, metal=0.0, rough=0.5, emit=None, strength=0.0, coat=0.0):
    m=bpy.data.materials.new(name); m.use_nodes=True
    b=m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value=srgb(base)
    b.inputs['Metallic'].default_value=metal
    b.inputs['Roughness'].default_value=rough
    if emit:
        b.inputs['Emission Color'].default_value=srgb(emit)
        b.inputs['Emission Strength'].default_value=strength
    if coat:
        b.inputs['Coat Weight'].default_value=coat
        b.inputs['Coat Roughness'].default_value=0.05
    m.use_backface_culling=True
    return m

def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)

# ---------------------------------------------------------------- tileable PBR maps
def image(name, rgb, data=False, quality=90):
    "rgb: float array HxWx3 in 0..1, saved as a JPEG and packed into the GLB"
    h,w,_=rgb.shape
    img=bpy.data.images.new(name,w,h,alpha=False)
    if data: img.colorspace_settings.name='Non-Color'
    px=np.ones((h,w,4),np.float32); px[...,:3]=np.clip(rgb,0,1)
    img.pixels.foreach_set(px.ravel())
    path=os.path.join(TMP,name+'.jpg')
    bpy.context.scene.render.image_settings.quality=quality
    img.filepath_raw=path; img.file_format='JPEG'; img.save()
    img.source='FILE'; img.filepath=path; img.reload()
    if data: img.colorspace_settings.name='Non-Color'
    img.pack()
    return img

def streaks(size, length, seed):
    "noise smeared along u (periodic), the grain of brushed metal"
    n=np.random.default_rng(seed).standard_normal((size,size))
    fx=np.fft.fftfreq(size)*size; fy=np.fft.fftfreq(size)*size
    k=np.exp(-((fx[None,:]*length/size*4)**2)-((fy[:,None]/(size*0.42))**2))
    k=k*(1-np.exp(-(fy[:,None]/(size*0.14))**2))   # no broad bands, which would read as wood grain
    out=np.real(np.fft.ifft2(np.fft.fft2(n)*k))
    return out/out.std()

def normal_from_height(h, strength):
    dx=(np.roll(h,-1,1)-np.roll(h,1,1))*0.5*strength
    dy=(np.roll(h,-1,0)-np.roll(h,1,0))*0.5*strength
    n=np.stack([-dx,-dy,np.ones_like(h)],-1)
    n/=np.linalg.norm(n,axis=-1,keepdims=True)
    return n*0.5+0.5

def hex_rgb(h):
    h=h.lstrip('#'); return np.array([int(h[i:i+2],16)/255 for i in (0,2,4)])

def textured(m, base=None, rough=None, metal=1.0, normal=None, strength=1.0):
    nt=m.node_tree; b=nt.nodes['Principled BSDF']
    def tex(img):
        t=nt.nodes.new('ShaderNodeTexImage'); t.image=img; return t
    if base is not None:
        nt.links.new(tex(base).outputs['Color'], b.inputs['Base Color'])
    if rough is not None:
        sep=nt.nodes.new('ShaderNodeSeparateColor')
        nt.links.new(tex(rough).outputs['Color'], sep.inputs['Color'])
        nt.links.new(sep.outputs['Green'], b.inputs['Roughness'])
        nt.links.new(sep.outputs['Blue'], b.inputs['Metallic'])
    if normal is not None:
        nm=nt.nodes.new('ShaderNodeNormalMap'); nm.inputs['Strength'].default_value=strength
        nt.links.new(tex(normal).outputs['Color'], nm.inputs['Color'])
        nt.links.new(nm.outputs['Normal'], b.inputs['Normal'])
    return m

def brushed(name, color, rough, metal, grain=1.0, size=512, seed=1, normal=None):
    "anodised, directionally brushed aluminium"
    s=streaks(size,90,seed); fine=streaks(size,14,seed+7)
    rng=np.random.default_rng(seed+3)
    # a handful of long hairline scratches
    scratch=np.zeros((size,size))
    for _ in range(46):
        x,y=rng.integers(0,size),rng.integers(0,size); l=rng.integers(20,size//2); slope=rng.uniform(-0.12,0.12)
        xs=(x+np.arange(l))%size; ys=(y+(np.arange(l)*slope).astype(int))%size
        scratch[ys,xs]=rng.uniform(0.3,1.0)
    base=hex_rgb(color)[None,None,:]*(1+grain*(0.024*s+0.016*fine)[...,None])+0.08*scratch[...,None]
    r=np.clip(rough+grain*(0.038*s+0.025*fine)-0.12*scratch,0.06,1)
    orm=np.stack([np.ones_like(r),r,np.full_like(r,metal)],-1)
    h=0.7*s+0.5*fine-1.6*scratch
    nimg=normal or image(name+'N', normal_from_height(h, 0.038*grain), True)
    m=mat(name,color,metal,rough)
    return textured(m, image(name+'C',base), image(name+'R',orm,True), normal=nimg)

def knurl_normal(name, size=256, cells=8, strength=5.0):
    u,v=np.meshgrid(np.arange(size)/size*cells, np.arange(size)/size*cells)
    d1=np.abs(((u+v)%1)-0.5)*2; d2=np.abs(((u-v)%1)-0.5)*2
    h=np.minimum(d1,d2)
    return image(name, normal_from_height(h, strength), True)

def box_uv(o, scale=0.85):
    "cube projection in world units; the grain runs along each rail"
    me=o.data
    uv=me.uv_layers.get('UVMap') or me.uv_layers.new(name='UVMap')
    for p in me.polygons:
        n=o.matrix_world.to_3x3()@p.normal; c=o.matrix_world@p.center
        along_x=abs(c.y)>3.5   # Blender y is the table's length
        ax=max(range(3),key=lambda i:abs(n[i]))
        for li in p.loop_indices:
            co=o.matrix_world@me.vertices[me.loops[li].vertex_index].co
            if ax==2: q=(co.x,co.y) if along_x else (co.y,co.x)
            elif ax==0: q=(co.y,co.z)
            else: q=(co.x,co.z)
            uv.data[li].uv=(q[0]/scale,q[1]/scale)

def occlusion(objs, size=2048, samples=64, distance=0.3, name='TableAO'):
    "bake ambient occlusion for every part into one atlas on a second UV set"
    scene=bpy.context.scene
    scene.render.engine='CYCLES'; scene.cycles.samples=samples; scene.cycles.device='CPU'
    if scene.world is None: scene.world=bpy.data.worlds.new('w')
    scene.world.light_settings.distance=distance
    for o in objs:
        if 'UVMap' not in o.data.uv_layers: o.data.uv_layers.new(name='UVMap')
        layer=o.data.uv_layers.new(name='AOUV'); o.data.uv_layers.active=layer
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs: o.select_set(True)
    bpy.context.view_layer.objects.active=objs[0]
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.0015)
    bpy.ops.object.mode_set(mode='OBJECT')
    img=bpy.data.images.new(name,size,size,alpha=False); img.colorspace_settings.name='Non-Color'
    mats={m for o in objs for m in o.data.materials}
    for m in mats:
        t=m.node_tree.nodes.new('ShaderNodeTexImage'); t.image=img; t.name='aobake'
        m.node_tree.nodes.active=t
    scene.render.bake.margin=4
    bpy.ops.object.bake(type='AO', use_clear=True, margin=4)
    px=np.empty(size*size*4,np.float32); img.pixels.foreach_get(px)
    ao=px.reshape(size,size,4)[...,:3]
    baked=image(name+'Map', 0.12+0.88*ao, True, 86)
    group=bpy.data.node_groups.get('glTF Material Output')
    if group is None:
        group=bpy.data.node_groups.new('glTF Material Output','ShaderNodeTree')
        group.interface.new_socket(name='Occlusion',in_out='INPUT',socket_type='NodeSocketFloat')
    for m in mats:
        nt=m.node_tree
        nt.nodes.remove(nt.nodes['aobake'])
        t=nt.nodes.new('ShaderNodeTexImage'); t.image=baked
        uvn=nt.nodes.new('ShaderNodeUVMap'); uvn.uv_map='AOUV'
        g=nt.nodes.new('ShaderNodeGroup'); g.node_tree=group
        nt.links.new(uvn.outputs['UV'],t.inputs['Vector'])
        nt.links.new(t.outputs['Color'],g.inputs['Occlusion'])
    for o in objs: o.data.uv_layers.active=o.data.uv_layers['UVMap']

# all helpers take glTF coords (Y-up); Blender = (x,-z,y)
def B(x,y,z): return (x,-z,y)

def obj(name, verts, faces, mats, fmats=None, recalc=True):
    me=bpy.data.meshes.new(name)
    me.from_pydata([B(*v) for v in verts],[],faces)
    for m in mats: me.materials.append(m)
    if fmats:
        for p,i in zip(me.polygons,fmats): p.material_index=i
    bm=bmesh.new(); bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm,verts=bm.verts,dist=1e-5)
    if recalc: bmesh.ops.recalc_face_normals(bm,faces=bm.faces)
    bm.to_mesh(me); bm.free()
    o=bpy.data.objects.new(name,me); bpy.context.collection.objects.link(o)
    return o

def apply_mod(o, mod):
    bpy.context.view_layer.objects.active=o
    bpy.ops.object.modifier_apply(modifier=mod.name)

def bevel(o,w,seg=2,angle=30):
    m=o.modifiers.new('bv','BEVEL'); m.width=w; m.segments=seg
    m.limit_method='ANGLE'; m.angle_limit=math.radians(angle); m.harden_normals=False
    m.use_clamp_overlap=True
    apply_mod(o,m)

def prism(name, pts, y0, y1, m, bv=0.0, seg=1):
    "extrude polygon of (x,z) between y0 and y1"
    n=len(pts)
    V=[(x,y0,z) for x,z in pts]+[(x,y1,z) for x,z in pts]
    F=[list(range(n))[::-1],[n+i for i in range(n)]]
    F+=[[i,(i+1)%n,n+(i+1)%n,n+i] for i in range(n)]
    o=obj(name,V,F,[m])
    if bv: bevel(o,bv,seg)
    return o

def box(x0,x1,y0,y1,z0,z1,m,bv=0.0,seg=1,name='box'):
    x0,x1=sorted((x0,x1)); z0,z1=sorted((z0,z1))
    return prism(name,[(x0,z0),(x1,z0),(x1,z1),(x0,z1)],y0,y1,m,bv,seg)

def cyl(x,y0,y1,z,r,m,n=10,bv=0.0):
    return prism('cyl',[(x+r*math.cos(2*math.pi*i/n),z+r*math.sin(2*math.pi*i/n)) for i in range(n)],y0,y1,m,bv)

def finalize(prefix, objs):
    "join by material, smooth with sharp edges"
    groups={}
    for o in objs:
        groups.setdefault(o.data.materials[0].name,[]).append(o)
    out=[]
    for mname,g in groups.items():
        bpy.ops.object.select_all(action='DESELECT')
        for o in g: o.select_set(True)
        bpy.context.view_layer.objects.active=g[0]
        if len(g)>1: bpy.ops.object.join()
        o=bpy.context.view_layer.objects.active
        o.name=prefix+'_'+mname; o.data.name=o.name
        smooth(o)
        out.append(o)
    return out

def smooth(o,ang=35):
    me=o.data
    for p in me.polygons: p.use_smooth=True
    me.set_sharp_from_angle(angle=math.radians(ang))

def export(fname):
    bpy.ops.export_scene.gltf(filepath=OUT+'/'+fname, export_format='GLB', export_yup=True,
        export_apply=True, export_texcoords=True, export_normals=True, export_image_format='AUTO', export_cameras=False, export_lights=False, export_animations=False)

# ---------------------------------------------------------------- TABLE
HX,HZ=2.0,3.6
def outline(u):
    a,b=HX+u,HZ+u; c=0.72*u
    return [(a,-(b-c)),(a,b-c),(a-c,b),(-(a-c),b),(-a,b-c),(-a,-(b-c)),(-(a-c),-b),(a-c,-b)]

def loop_solid(name, profile, m):
    "closed (u,y) profile swept round the chamfered rectangle"
    V=[];n=8;P=len(profile)
    for u,y in profile:
        V+=[(x,y,z) for x,z in outline(u)]
    F=[]
    for j in range(P):
        k=(j+1)%P
        for i in range(n):
            i2=(i+1)%n
            F.append([j*n+i,j*n+i2,k*n+i2,k*n+i])
    return obj(name,V,F,[m])

def table():
    reset()
    gun=brushed('TableGunmetal','#4a5566',0.36,0.9,seed=1)
    armor=brushed('TableArmor','#8a96aa',0.31,0.92,grain=1.15,seed=11)
    chrome=brushed('TableTrim','#ccd6e6',0.17,1.0,grain=0.6,size=256,seed=21)
    dark=brushed('TableDark','#141922',0.5,0.65,grain=0.8,size=256,seed=31)
    sub=mat('TableSubBase','#050a14',0.2,0.6)
    cyan=mat('LEDCyan','#06384a',0.0,0.35,'#18c8ff',3.0)
    red=mat('LEDRed','#4a0610',0.0,0.35,'#ff2448',3.2)
    lamp=mat('LEDAmber','#3a1402',0.0,0.4,'#ff6a1a',2.5)
    led=lambda z: cyan if z>0 else red
    O=[]

    # main rail: inner bumper -> ledge -> stepped top -> chamfered outer edge
    rail=loop_solid('rail',[(0,-0.06),(0,0.115),(0.035,0.150),(0.105,0.150),(0.125,0.185),(0.145,0.222),
                           (0.165,0.232),(0.405,0.232),(0.480,0.165),(0.480,0.020),(0.455,-0.005),(0.455,-0.06)],gun)
    # goal pockets
    cutters=[]
    for s in (1,-1):
        c=box(-0.74,0.74,-0.046,0.118, s*(HZ-0.06), s*(HZ+0.37), dark)
        cutters.append(c)
        md=rail.modifiers.new('cut','BOOLEAN'); md.operation='DIFFERENCE'; md.object=c; md.solver='EXACT'; md.material_mode='TRANSFER'
        apply_mod(rail,md)
    for c in cutters: bpy.data.objects.remove(c)
    bevel(rail,0.007,2)
    # split by material so joining stays clean
    bpy.ops.object.select_all(action='DESELECT'); rail.select_set(True); bpy.context.view_layer.objects.active=rail
    bpy.ops.mesh.separate(type='MATERIAL')
    for o in list(bpy.context.selected_objects):
        used=o.data.materials[o.data.polygons[0].material_index]
        o.data.materials.clear(); o.data.materials.append(used)
        for p in o.data.polygons: p.material_index=0
        O.append(o)

    # chrome lip on the bumper crest and the outer top edge
    def band(u0,u1,y0,y1,m,goalgap=False):
        O.append(loop_solid('band',[(u0,y0),(u0,y1),(u1,y1),(u1,y0)],m))
    band(0.040,0.058,0.147,0.157,chrome)
    band(0.392,0.410,0.228,0.242,chrome)

    # ---- goals
    for s in (1,-1):
        m=cyan if s>0 else red
        z=lambda u: s*(HZ+u)
        # back-wall light bar, floor goal line, ceiling strip, side strips
        O.append(box(-0.69,0.69,0.010,0.092, z(0.340),z(0.372), m,0.006))
        O.append(box(-0.72,0.72,-0.048,-0.034, z(0.035),z(0.085), m,0.003))
        O.append(box(-0.64,0.64,0.108,0.120, z(0.20),z(0.25), m))
        O.append(box(-0.74,0.74,0.121,0.140, z(-0.004),z(0.006), m))
        for sx in (-1,1):
            O.append(box(sx*0.740,sx*0.760,-0.040,0.140, z(-0.004),z(0.006), m))
            O.append(box(sx*0.728,sx*0.742,-0.02,0.095, z(0.06),z(0.33), m))
            # goal-mouth posts on the rail top
            O.append(box(sx*0.75,sx*0.90,0.225,0.305, z(0.11),z(0.43), armor,0.022,2))
            O.append(box(sx*0.795,sx*0.855,0.303,0.314, z(0.17),z(0.37), m,0.004))
        # lintel hood over goal
        O.append(box(-0.75,0.75,0.228,0.268, z(0.19),z(0.40), armor,0.016,2))
        O.append(box(-0.66,0.66,0.266,0.278, z(0.245),z(0.295), m,0.004))
        O.append(box(-0.70,0.70,0.228,0.243, z(0.135),z(0.165), m,0.003))

    # ---- armor plates (panel seams), vents, pills, bolts
    def bolt(x,z_,y):
        O.append(cyl(x,y-0.006,y+0.0035,z_,0.024,chrome,20,0.002))
        O.append(cyl(x,y-0.004,y+0.0045,z_,0.0175,dark,20))
        O.append(cyl(x,y-0.004,y+0.010,z_,0.0135,chrome,6,0.0018))
        O.append(cyl(x,y+0.006,y+0.0105,z_,0.0062,dark,6))
    # side rails
    edges=[-3.22,-2.36,-1.5,-0.62,0.0,0.62,1.5,2.36,3.22]
    kinds=['bar','vent','plain','plain','plain','plain','vent','bar']
    for sx in (-1,1):
        X=lambda u: sx*(HX+u)
        for (a,b),k in zip(zip(edges,edges[1:]),kinds):
            a+=0.012;b-=0.012; zm=(a+b)/2
            if k=='vent':
                for u0,u1,za,zb in ((0.175,0.215,a,b),(0.345,0.385,a,b),(0.213,0.347,a,a+0.09),(0.213,0.347,b-0.09,b)):
                    O.append(box(X(u0),X(u1),0.228,0.262,za,zb,armor,0.008))
                O.append(box(X(0.212),X(0.348),0.229,0.236,a+0.085,b-0.085,dark))
                t=a+0.12
                while t<b-0.13:
                    O.append(box(X(0.222),X(0.338),0.234,0.252,t,t+0.032,gun,0.006)); t+=0.064
            else:
                O.append(box(X(0.175),X(0.385),0.228,0.260,a,b,armor,0.012,2))
                if k=='bar':
                    O.append(box(X(0.245),X(0.315),0.258,0.265,a+0.10,b-0.10,dark,0.003))
                    O.append(box(X(0.262),X(0.298),0.262,0.272,a+0.12,b-0.12,led(zm),0.004))
                else:
                    O.append(box(X(0.215),X(0.345),0.258,0.266,a+0.07,b-0.07,gun,0.004))
            for t in (a+0.035,b-0.035):
                bolt(X(0.195),t,0.262); bolt(X(0.365),t,0.262)
        # long inner light line on the ledge
        for a,b in ((-3.45,-2.40),(-2.32,-1.2),(-1.12,-0.04),(0.04,1.12),(1.2,2.32),(2.40,3.45)):
            O.append(box(X(0.074),X(0.096),0.147,0.156,a,b,led((a+b)/2)))
    # end rails
    for s in (1,-1):
        Z=lambda u: s*(HZ+u)
        for sx in (-1,1):
            a,b=0.93,1.68
            O.append(box(sx*a,sx*b,0.228,0.260,Z(0.175),Z(0.385),armor,0.012,2))
            O.append(box(sx*(a+0.09),sx*(b-0.09),0.258,0.265,Z(0.248),Z(0.312),dark,0.003))
            O.append(box(sx*(a+0.11),sx*(b-0.11),0.262,0.272,Z(0.263),Z(0.297),led(s),0.004))
            for t in (a+0.035,b-0.035):
                bolt(sx*t,Z(0.195),0.262); bolt(sx*t,Z(0.365),0.262)
            O.append(box(sx*0.90,sx*1.80,0.147,0.156,Z(0.068),Z(0.092),led(s)))

    # ---- corner armor
    for sx in (-1,1):
        for s in (1,-1):
            P=lambda x,z_: (sx*x, s*z_)
            def poly(d,o_):
                # L-shaped chamfer block, inner offset d, outer offset o_
                c=0.72*o_; a,b=HX+o_,HZ+o_
                return [P(HX+d,HZ-0.36),P(a,HZ-0.36),P(a,b-c),P(a-c,b),P(HX-0.28,b),P(HX-0.28,HZ+d),P(HX+d-0.02,HZ+d)]
            O.append(prism('corner',poly(0.11,0.505),0.14,0.292,armor,0.028,2))
            O.append(prism('cornercap',[P(2.17,3.36),P(2.39,3.36),P(2.39,3.69),P(2.21,3.87),P(1.84,3.87),P(1.84,3.77),P(2.17,3.70)],0.285,0.312,gun,0.012,2))
            # diagonal LED on the cap
            O.append(prism('cled',[P(2.305,3.62),P(2.345,3.66),P(2.17,3.835),P(2.13,3.795)],0.308,0.320,led(s),0.004))
            for bx,bz in ((2.28,3.41),(1.89,3.82),(2.22,3.55)):
                bolt(sx*bx,s*bz,0.314)
            # corner pylon down the skirt
            O.append(prism('pylon',[P(2.30,3.40),P(2.52,3.40),P(2.52,3.74),P(2.24,4.02),P(1.92,4.09),P(1.92,3.9)],-0.66,0.03,gun,0.035,2))

    # ---- cabinet skirt
    O.append(loop_solid('skirt',[(0.20,-0.052),(0.455,-0.052),(0.455,-0.10),(0.415,-0.135),(0.415,-0.50),
                                 (0.455,-0.54),(0.455,-0.585),(0.36,-0.65),(0.20,-0.65)],gun))
    band(0.450,0.468,-0.075,-0.055,chrome)
    band(0.450,0.466,-0.580,-0.560,chrome)
    # side fascia: protruding modules with light bars
    for sx in (-1,1):
        X=lambda u: sx*(HX+u)
        for a,b in ((-3.15,-1.75),(-1.60,-0.06),(0.06,1.60),(1.75,3.15)):
            zm=(a+b)/2; m=led(zm)
            O.append(box(X(0.40),X(0.475),-0.265,-0.145,a,b,armor,0.022,2))
            O.append(box(X(0.470),X(0.482),-0.232,-0.180,a+0.07,b-0.07,dark,0.003))
            O.append(box(X(0.476),X(0.490),-0.220,-0.192,a+0.10,b-0.10,m,0.004))
            O.append(box(X(0.40),X(0.445),-0.485,-0.335,a+0.08,b-0.08,dark,0.012))
            t=a+0.17
            while t<a+0.62:
                O.append(box(X(0.435),X(0.458),-0.465,-0.355,t,t+0.038,gun,0.006)); t+=0.078
            O.append(box(X(0.442),X(0.456),-0.425,-0.397,a+0.72,b-0.17,m,0.004))
    # end fascia
    for s in (1,-1):
        Z=lambda u: s*(HZ+u); m=led(s)
        for sx in (-1,1):
            O.append(box(sx*0.10,sx*1.72,-0.265,-0.145,Z(0.40),Z(0.475),armor,0.022,2))
            O.append(box(sx*0.18,sx*1.64,-0.232,-0.180,Z(0.470),Z(0.482),dark,0.003))
            O.append(box(sx*0.22,sx*1.60,-0.220,-0.192,Z(0.476),Z(0.490),m,0.004))
            O.append(box(sx*0.96,sx*1.70,-0.485,-0.335,Z(0.40),Z(0.445),dark,0.012))
            t=1.04
            while t<1.62:
                O.append(box(sx*t,sx*(t+0.038),-0.465,-0.355,Z(0.435),Z(0.458),gun,0.006)); t+=0.078
            O.append(box(sx*1.76,sx*1.84,-0.225,-0.190,Z(0.41),Z(0.428),lamp,0.004))
        # center emblem housing
        O.append(box(-0.88,0.88,-0.50,-0.32,Z(0.40),Z(0.49),armor,0.035,2))
        O.append(box(-0.74,0.74,-0.455,-0.365,Z(0.48),Z(0.497),dark,0.006))
        O.append(box(-0.66,0.66,-0.425,-0.395,Z(0.492),Z(0.506),m,0.005))

    # dark sub-base below the ice + underside
    O.append(box(-2.02,2.02,-0.075,-0.050,-3.62,3.62,sub))
    O.append(prism('bottom',outline(0.24),-0.65,-0.61,dark))
    # goal sensors: a row of lenses along the back of each pocket
    for s in (1,-1):
        m=cyan if s>0 else red
        for i in range(-4,5):
            x=i*0.14
            O.append(box(x-0.030,x+0.030,0.094,0.108, s*(HZ+0.322),s*(HZ+0.340), dark,0.004))
            O.append(box(x-0.012,x+0.012,0.097,0.105, s*(HZ+0.317),s*(HZ+0.324), m,0.002))
    parts=finalize('Table',O)
    for o in parts: box_uv(o)
    # the ice is drawn by the game, so stand one in while occlusion is baked
    ground=box(-HX,HX,-0.06,0.0,-HZ,HZ,dark)
    occlusion(parts)
    bpy.data.objects.remove(ground)
    export('hyper-puck-table.glb')

# ---------------------------------------------------------------- LATHE
def lathe(name, profile, mats, n=64):
    "profile: list of (r,y,matIndex of segment ending here), from bottom axis to top axis"
    V=[];rings=[]
    for r,y,_ in profile:
        if r<1e-6:
            rings.append([len(V)]); V.append((0,y,0))
        else:
            rings.append(list(range(len(V),len(V)+n)))
            V+=[(r*math.cos(2*math.pi*i/n),y,r*math.sin(2*math.pi*i/n)) for i in range(n)]
    F=[];FM=[]
    for j in range(1,len(profile)):
        a,b=rings[j-1],rings[j];mi=profile[j][2]
        for i in range(n):
            k=(i+1)%n
            if len(a)==1: f=[a[0],b[i],b[k]]
            elif len(b)==1: f=[a[i],b[0],a[k]]
            else: f=[a[i],b[i],b[k],a[k]]
            F.append(f);FM.append(mi)
    o=obj(name,V,F,mats,FM)
    smooth(o,42)
    return o

def lathe_uv(o, around, per_unit):
    "u wraps round the axis, v follows the radius and height"
    me=o.data; uv=me.uv_layers.new(name='UVMap')
    for p in me.polygons:
        angs=[math.atan2(me.vertices[me.loops[li].vertex_index].co.y, me.vertices[me.loops[li].vertex_index].co.x) for li in p.loop_indices]
        rads=[math.hypot(me.vertices[me.loops[li].vertex_index].co.x, me.vertices[me.loops[li].vertex_index].co.y) for li in p.loop_indices]
        ref=angs[max(range(len(rads)),key=lambda i:rads[i])]
        for li,a,r in zip(p.loop_indices,angs,rads):
            if r<1e-5: a=ref
            while a-ref>math.pi: a-=2*math.pi
            while ref-a>math.pi: a+=2*math.pi
            z=me.vertices[me.loops[li].vertex_index].co.z
            uv.data[li].uv=(a/(2*math.pi)*around,(r+z)*per_unit)

def mallet():
    reset()
    shell=mat('MalletShell','#1490e8',0.25,0.12,'#0a66b8',0.45,coat=1.0)
    glow=mat('MalletCoreGlow','#7fe4ff',0.0,0.25,'#18c8ff',3.0)
    base=mat('MalletBase','#0b0d12',0.0,0.85)
    collar=brushed('MalletCollar','#d5deec',0.24,1.0,grain=0.7,size=256,seed=41)
    grip=textured(mat('MalletGrip','#1490e8',0.3,0.42), normal=knurl_normal('MalletKnurl',strength=6.0))
    S,G,P,C,K=0,1,2,3,4
    # felt, lower bumper, brushed collar, frosted LED rim, bowl, neck, knurled grip
    pr=[(0,0,P),(0.296,0,P),(0.309,0.003,P),(0.313,0.013,P),
        (0.328,0.014,S),(0.337,0.019,S),(0.340,0.028,S),(0.340,0.038,S),(0.336,0.043,S),
        (0.327,0.045,S),(0.327,0.049,C),(0.336,0.051,C),(0.3395,0.055,C),(0.3395,0.066,C),(0.336,0.070,C),(0.328,0.072,C),
        (0.328,0.075,S),(0.338,0.078,S),(0.340,0.086,S),(0.338,0.097,S),(0.332,0.105,S),(0.322,0.110,S),
        (0.314,0.112,S),(0.310,0.111,C),(0.305,0.108,C),
        (0.301,0.109,G),(0.294,0.116,G),(0.286,0.119,G),(0.277,0.117,G),(0.271,0.111,G),
        (0.267,0.112,C),(0.261,0.108,C),(0.256,0.098,C),
        (0.250,0.062,S),(0.244,0.050,S),(0.236,0.045,S),
        (0.222,0.043,S),(0.214,0.043,G),(0.208,0.047,S),
        (0.205,0.070,S),(0.198,0.080,S),(0.189,0.085,S),
        (0.185,0.088,C),(0.183,0.103,C),(0.178,0.108,C),(0.172,0.110,C),
        (0.166,0.115,S),(0.1625,0.130,S)]
    y=0.130
    for i in range(5):
        pr+=[(0.1625,y+0.010,S),(0.157,y+0.0125,S),(0.157,y+0.0145,P),(0.1625,y+0.017,S)]
        y+=0.017
    pr+=[(0.165,0.216,S),(0.172,0.220,C),(0.173,0.226,C),(0.166,0.231,C)]
    for i in range(1,19):
        t=math.radians(i*90/18)
        pr.append((0.166*math.cos(t),0.231+0.128*math.sin(t),K))
    pr[-1]=(0,0.359,K)
    o=lathe('Mallet',pr,[shell,glow,base,collar,grip],128)
    lathe_uv(o,14,13.0)
    export('hyper-puck-mallet.glb')

def puck():
    reset()
    body=mat('PuckShell','#e85a00',0.35,0.18,'#c23c00',0.55,coat=1.0)
    ring=mat('PuckRingGlow','#ffd070',0.0,0.3,'#ffaa22',2.6)
    edge=mat('PuckEdgeGlow','#ff8a20',0.0,0.3,'#ff6a00',3.0)
    collar=brushed('PuckCollar','#e2d6cc',0.2,1.0,grain=0.7,size=256,seed=51)
    S,R,E,C=0,1,2,3
    pr=[(0,0,S),(0.186,0,S),(0.196,0.002,C),(0.208,0.013,C),(0.210,0.018,C),
        (0.210,0.023,S),(0.2035,0.025,S),(0.2035,0.050,E),(0.210,0.052,S),(0.210,0.057,S),
        (0.208,0.062,C),(0.196,0.074,C),(0.190,0.0755,C),
        (0.172,0.075,S),(0.168,0.069,S),(0.148,0.069,R),(0.144,0.075,S),
        (0.128,0.076,C),(0.122,0.074,C),(0.108,0.075,S),(0.104,0.069,S),(0.086,0.069,R),(0.082,0.074,S),
        (0.060,0.076,S),(0.052,0.078,C),(0.046,0.0715,C),(0.036,0.0715,R),(0.030,0.076,S),(0,0.078,S)]
    o=lathe('Puck',pr,[body,ring,edge,collar],128)
    lathe_uv(o,8,9.0)
    export('hyper-puck-puck.glb')

# ---------------------------------------------------------------- the light arch behind the far goal
def arch():
    reset()
    gun=brushed('ArchGunmetal','#3b4556',0.38,0.9,seed=61)
    chrome=brushed('ArchTrim','#b9c4d8',0.2,1.0,grain=0.6,size=256,seed=71)
    dark=mat('ArchDark','#05070d',0.3,0.35)
    left=mat('ArchLEDA','#06384a',0.0,0.35,'#18c8ff',3.0)
    right=mat('ArchLEDB','#4a0610',0.0,0.35,'#ff2448',3.2)
    word=mat('ArchSign','#dff6ff',0.0,0.4,'#bfeaff',2.2)
    O=[]
    Z=-4.34
    for sx,m in ((-1,left),(1,right)):
        x=sx*2.78
        O.append(box(x-0.17,x+0.17,-1.8,-1.62,Z-0.22,Z+0.22,gun,0.03,2))
        O.append(box(x-0.085,x+0.085,-1.65,0.90,Z-0.09,Z+0.09,gun,0.025,3))
        O.append(box(x-0.022,x+0.022,-1.45,0.66,Z+0.086,Z+0.102,m,0.006))
        O.append(box(x-0.125,x+0.125,0.50,0.92,Z-0.13,Z+0.13,chrome,0.035,3))
        O.append(box(x-0.07,x+0.07,0.57,0.85,Z+0.125,Z+0.140,dark,0.01))
        for k in range(4):
            O.append(box(x-0.048,x+0.048,0.60+k*0.06,0.625+k*0.06,Z+0.137,Z+0.148,m,0.003))
        # beam halves, so each side glows in its goal's colour
        O.append(box(sx*0.86,sx*2.70,0.64,0.80,Z-0.075,Z+0.075,gun,0.03,3))
        O.append(box(sx*0.95,sx*2.58,0.655,0.682,Z+0.072,Z+0.086,m,0.004))
        O.append(box(sx*0.95,sx*2.58,0.795,0.810,Z-0.02,Z+0.02,chrome,0.004))
        for t in (1.25,1.62,1.99,2.36):
            O.append(box(sx*(t-0.012),sx*(t+0.012),0.70,0.775,Z+0.072,Z+0.082,dark,0.002))
    # sign housing
    O.append(box(-0.98,0.98,0.50,0.93,Z-0.11,Z+0.09,gun,0.06,3))
    O.append(box(-0.90,0.90,0.555,0.875,Z+0.085,Z+0.104,dark,0.012,2))
    O.append(box(-0.88,0.88,0.515,0.530,Z+0.085,Z+0.100,left,0.003))
    O.append(box(-0.88,0.88,0.900,0.915,Z+0.085,Z+0.100,right,0.003))
    parts=finalize('Arch',O)
    for o in parts: box_uv(o,0.9)
    cu=bpy.data.curves.new('word','FONT'); cu.body='HYPER PUCK'; cu.size=0.235
    cu.align_x='CENTER'; cu.align_y='CENTER'; cu.extrude=0.006; cu.offset=0.0022; cu.space_character=1.08
    t=bpy.data.objects.new('ArchWord',cu); bpy.context.collection.objects.link(t)
    t.location=(0,-(Z+0.115),0.715); t.rotation_euler=(math.radians(90),0,0)
    bpy.ops.object.select_all(action='DESELECT'); t.select_set(True); bpy.context.view_layer.objects.active=t
    bpy.ops.object.convert(target='MESH'); t.data.materials.append(word)
    export('hyper-puck-arch.glb')

table(); mallet(); puck(); arch()
