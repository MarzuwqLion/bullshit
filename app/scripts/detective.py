"""Rebuild from app/ with Blender 5.3 --background --factory-startup --python scripts/detective.py."""
import sys
import bpy
# Pass -- reporter or -- analyst after the Blender options for the other elves.
role=sys.argv[sys.argv.index('--')+1] if '--' in sys.argv else 'detective'
if role not in ('detective','reporter','analyst'):
    raise ValueError(role)
detective=role=='detective'
reporter=role=='reporter'
from math import sin, cos, pi, exp, radians
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from pathlib import Path

bpy.ops.wm.read_factory_settings(use_empty=True)
root = Path(__file__).resolve().parents[1]
scene = bpy.context.scene
materials = {}

# Front elevation in reference pixels, measured from the character's center.
def point(x,y,z):
    return Vector((x,-z,665-y)) / 330

def finish(obj,name,color=None,parent=None):
    obj.name=name
    if color:
        if color not in materials:
            mat=bpy.data.materials.new(color)
            mat.use_nodes=True
            bs=mat.node_tree.nodes.get("Principled BSDF")
            rgb=[(int(color[i:i+2],16)/255)**2.2 for i in (0,2,4)]
            bs.inputs["Base Color"].default_value=(*rgb,1)
            bs.inputs["Roughness"].default_value=.28 if color in (metal,iris,ink,brass) else .71
            if color in (metal,brass):
                bs.inputs["Metallic"].default_value=.42
            if color==glass:
                bs.inputs["Alpha"].default_value=.18 if detective else .047
                mat.surface_render_method='BLENDED'
            materials[color]=mat
        obj.data.materials.append(materials[color])
        for poly in getattr(obj.data,"polygons",()):
            poly.use_smooth=True
    if parent:
        obj.parent=parent
        obj.location-=parent.matrix_world.translation
    bpy.context.view_layer.update()
    return obj

def pivot(name,pos,parent=None):
    bpy.ops.object.empty_add(location=point(*pos))
    return finish(bpy.context.object,name,None,parent)

def ball(name,c,p,r,parent=None,angle=0):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=20 if max(r)>6 else 12,ring_count=12 if max(r)>6 else 8,location=point(*p))
    o=bpy.context.object
    o.scale=Vector((r[0],r[2],r[1]))/330
    o.rotation_euler.y=radians(angle)
    return finish(o,name,c,parent)

def mesh(name,c,verts,faces,parent=None,sub=1):
    data=bpy.data.meshes.new(name)
    data.from_pydata([point(*v) for v in verts],[],faces)
    o=bpy.data.objects.new(name,data)
    scene.collection.objects.link(o)
    if sub:
        o.modifiers.new("Tailoring","SUBSURF").levels=sub
    return finish(o,name,c,parent)

# Each section gives height, half width, depth radius and optional x,z offsets.
def loft(name,c,rows,parent=None,shape=None,n=28,sub=1):
    verts=[]
    faces=[]
    for j,row in enumerate(rows):
        y,w,d,x,z=(*row,0,0)[:5]
        for i in range(n):
            a=2*pi*i/n
            v=(x+w*sin(a),y,z+d*cos(a))
            verts.append(shape(*v,a) if shape else v)
            if j:
                k=j*n+i
                l=j*n+(i+1)%n
                faces.append((k-n,k,l,l-n))
    end=len(verts)
    faces.extend([list(range(n)),list(reversed(range(end-n,end)))])
    return mesh(name,c,verts,faces,parent,sub)

def cord(name,c,pts,width,parent=None,loop=False):
    data=bpy.data.curves.new(name,'CURVE')
    data.dimensions='3D'
    data.resolution_u=4
    data.bevel_depth=width/330
    data.bevel_resolution=1
    data.use_fill_caps=True
    path=data.splines.new("BEZIER")
    path.bezier_points.add(len(pts)-1)
    for b,p in zip(path.bezier_points,pts):
        b.co=point(*p[:3])
        b.handle_left_type=b.handle_right_type='AUTO'
        b.radius=p[3] if len(p)>3 else 1
    path.use_cyclic_u=loop
    if name=='Buckle':
        for b in path.bezier_points:
            b.handle_left_type=b.handle_right_type='VECTOR'
    o=bpy.data.objects.new(name,data)
    scene.collection.objects.link(o)
    return finish(o,name,c,parent)

# Fit tailoring to the subdivided shell, including the waist folds.
# Local coordinates are still in pattern units until point() converts them.
def surface(obj):
    evaluated=obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    data=evaluated.data
    tree=BVHTree.FromPolygons([v.co.copy() for v in data.vertices],
        [list(p.vertices) for p in data.polygons])
    def depth(x,y,side=1):
        hit=tree.ray_cast(point(x,y,side*160),Vector((0,side,0)))[0]
        if hit is None:
            raise ValueError(f"{obj.name} does not support fabric at {x}, {y}")
        return -hit.y*330
    return depth

def sample(rows,t):
    i=min(int(t),len(rows)-2)
    return tuple(a+(b-a)*(t-i) for a,b in zip(rows[i],rows[i+1]))

def facing(name,color,rows,thickness,base=None,side=1,across=8,steps=4):
    """A closed strip with a buried underside and a rounded, raised outer edge.
    Sections are (height, left edge, right edge[, extra height at the ridge]).
    """
    depth=base or shell
    verts,faces=[],[]
    width=across+1
    last=(len(rows)-1)*steps
    for j in range(last+1):
        y,left,right,*lift=sample(rows,j/steps)
        for i in range(width):
            u=i/across
            x=left+(right-left)*u
            z=depth(x,y,side)
            roll=min(1,i,across-i,j,last-j)
            rise=thickness*(.64+.36*roll)+(lift[0] if lift else 0)
            verts.extend([(x,y,z+side*rise),(x,y,z-side*1.25)])
            k=2*(j*width+i)
            if i and j:
                a,b,c,d=k-2*width-2,k-2,k,k-2*width
                faces.extend([(a,b,c,d),(a+1,d+1,c+1,b+1)])
                if i==1: faces.append((a,a+1,b+1,b))
                if i==across: faces.append((c,c+1,d+1,d))
                if j==1: faces.append((d,d+1,a+1,a))
                if j==last: faces.append((b,b+1,c+1,c))
    if side<0:
        faces=[f[::-1] for f in faces]
    return mesh(name,color,verts,faces,body,0)

def seam(name,color,rows,width,base=None,side=1):
    depth=base or shell
    pts=[]
    for i in range((len(rows)-1)*4+1):
        x,y=sample(rows,i/4)
        pts.append((x,y,depth(x,y,side)+side*width*.22))
    cord(name,color,pts,width,body)

def mirror(rows,s):
    return [(y,min(a*s,b*s),max(a*s,b*s),*rest) for y,a,b,*rest in rows]

skin='97634c'
shadow='704331'
hair='291b18'
ink='180f0b'
iris='694127'
white='fff9ec'
coat='c6ae88'
edge='bea57e'
light='cfb68b'
leather='63402e'
sole='38271e'
trouser='524333'
tie='483327'
brass='987344'
glass='a2dcf2'
metal='a0abae'
if not detective:
    skin,shadow=('bb805b','956042') if reporter else ('ecc09a','d49878')
    hair='30201c' if reporter else '222125'
    coat,light,edge=('976a4c','a57757','69452f') if reporter else ('353b49','414858','262934')
    trouser,sole,leather=('50392c','493124','734932') if reporter else ('2e3038','202126','282830')
    brass='d5a453' if reporter else 'a3a3a5'
    white='fff2d5' if reporter else 'fffaf1'
ribbon='574032'
body=pivot("Torso",(0,386,0))
head=pivot("Head",(0,233,0),body)
ball("Neck",skin,(0,236,0),(24,35,24),body)

def smile_line(x):
    if not detective:
        return 203.5-(2.4 if reporter else 1.55)*(x/18)**2-.55*x/18
    return 205.9-5.8*(x/25)**2-.7*x/25

def sculpt(x,y,z,a):
    def bump(u,v,w,h):
        return exp(-((abs(x)-u)/w)**2-((y-v)/h)**2)
    # Shape the bridge, domed tip and alae as one continuous surface.
    tip=exp(-((x/15)**4+((y-184)/8.6)**4))
    mouth=y-smile_line(x)
    lips=exp(-(x/21)**4)*(2.6*exp(-((mouth+2.1)/2.5)**2)
          +3.7*exp(-((mouth-4.1)/3.4)**2)-1.5*exp(-(mouth/1.5)**2))
    z+=max(0,cos(a))*(7*bump(29,188,17,16)-5.5*bump(23,166,15,10)
        +4*bump(24,149,19,9)+6*bump(0,175,10,18)
        +7*tip+6*bump(0,184,13,9)+4*bump(12,186,5,6)
        -1.8*bump(17,186,3,7)-2*bump(0,193,14,4)
        +5*bump(0,202,25,11)-3*bump(22,202,6,5)+lips
        +5*bump(0,222,19,10)-1.6*bump(0,215,14,3))
    if not detective:
        z+=max(0,cos(a))*(-7*tip-6*bump(0,184,13,9)-4*bump(12,186,5,6)
            +1.8*bump(17,186,3,7)+2*bump(0,193,14,4)-.44*lips
            +(11 if reporter else 9)*bump(0,185,8.7,5.5)+3*bump(6,186,4,4)
            -1.8*bump(0,190,9,2)-2*bump(0,222,19,10)-2*bump(28,188,17,16))
        x*=1-(.16 if reporter else .12)*exp(-((y-219)/20)**2)
    return x,y,z

sections=[(105,21,19,0,0),(119,45,42,0,0),(139,51,49,0,0),(150,52,50,0,0),
    (158,52,50,0,0),(165,51,50,0,0),(171,51,50,0,0),(177,51,51,0,0),
    (190,51,51,0,0),(199,49,50,0,0),(206,46,49,0,0),(215,41,47,0,1),
    (224,33,42,0,4),(231,26,33,0,8),(235,17,22,0,13),(236,9,12,0,16)]
# More sections through the lips and nose than the forehead.
rows=[]
for i,(a,b) in enumerate(zip(sections,sections[1:])):
    count=max(1,round((b[0]-a[0])/(1.45 if 177<=a[0]<215 else 6)))
    rows.extend(sample(sections,i+j/count) for j in range(count))
face=loft("Face",skin,rows+[sections[-1]],head,sculpt,120,1)
cheek_depth=surface(face)

# Tuck the hair under the brim and taper it into the nape.
hair_cap=loft("Hair",hair,[(106,36,28,0,-12),(122,50,37,0,-14),(141,56,45,0,-14),
    (161,55,45,0,-14),(180,50,38,0,-19),(198,43,28,0,-25),
    (206,30,19,0,-30),(208,17,10,0,-34)],head,sub=2)
for s in [-1,1]:
    loft("Pointed ear",skin,[(160,2,2,84*s),(161,8,4,78*s),(165,19,8,65*s),
        (174,19,11,62*s),(190,17,10,57*s),(199,11,7,53*s),(201,3,2,49*s)],head,sub=1)
    cord("Inner ear",shadow,[(49*s,189,9,.4),(58*s,174,10),(79*s,164,4,.1)],4,head)
    cord("Helix",skin,[(48*s,175,9),(58*s,168,10),(83*s,161,3,.45)],3,head)
    ball("Sideburn",hair,(49*s,151,8),(6.9,27,16),head,-7*s)
    eye=pivot("Eye"+str(s),(23*s,167,43),head)
    ball("Sclera",white,(23*s,167,41.6),(12.4,8.9,6.85),eye)
    gaze=pivot("Gaze"+str(s),(22*s,167,47),eye)
    center=22.8*s+(1.85 if detective else (2.7 if reporter else -3.2))
    ball("Limbal ring",'483124',(center,165.45,46.9),(7.58,7.78,2.45),gaze)
    ball("Iris",iris,(center,165.45,47.7),(7.3,7.4,2.35),gaze)
    ball("Pupil",ink,(center,165.2,49),(5.35,5.6,1.8),gaze)
    ball("Catchlight",'ffffff',(center+3,162.6,50.25),(1.38,1.38,.95),gaze)
    ball("Glint",white,(center-2.8,167.6,50.1),(.67,.67,.66),gaze)
    # Taper the lids into the eye corners and lay the brows against the forehead.
    cord("Lower lid",skin,[(11*s,170,46,.04),(20*s,174.6,46.1),(30*s,173.6,42),(36*s,169,38,.05)],1.1,eye)
    cord("Upper lid",skin,[(10*s,166,46,.12),(16*s,159,46),(25*s,157,45),
        (33*s,160,42),(36*s,167,39,.1)],1.64,eye)
    cord("Lash",hair,[(10*s,168,47,.1),(16*s,160,47),(25*s,158,46),
        (33*s,161,43),(36*s,168,39,.12)],1.04,eye)
    brow=[(11,144,.54),(13,144,.94),(20,143,1),(29,144,1),(36,147,.73),(41,152,.15)]
    if not detective:
        brow=[(10,146,.65),(15,145,.94),(26,144,1),(34,145,.66),(40,149,.05)]
        if not reporter:
            brow=[(12,146,.53),(18,143,.91),(25,142,1),(33,144,.65),(38,147,.05)]
        eye.scale.y=.88
        eye.scale.x=1.08
        cord("Wing",hair,[(25*s,158,46,.54),(32*s,159,44),(40*s,155,36,.04)],2,eye)
    cord("Brow",hair,[(s*x,y,cheek_depth(s*x,y)-(1.65 if detective else .65),r) for x,y,r in brow],5.75 if detective else (3.4 if reporter else 2.65),head)
    x=(11 if detective else 7)*s
    ball("Nostril",'613827' if detective else shadow,(x,189,cheek_depth(x,189)-.6),(2.7,1.1,1.25) if detective else (1.8,.7,.94),head,-13*s)
smile=[]
for x in range(-25,26,5):
    if not detective: x*=.66
    y=smile_line(x)
    smile.append((x,y,cheek_depth(x,y)+.18,1-.96*(x/(25 if detective else 16.5))**4))
cord("Smile",'592f20' if detective else '853832',smile,1.15,head)

if detective:
    # Pitch the whole hat independently of the face. A continuous rolled
    # profile joins the underside of the brim to the base of the crown.
    hat=pivot("Hat",(0,130,0),head)
    def crown(x,y,z,a):
        # Twin pinches above the ribbon and a long lengthwise crease on top.
        dent=exp(-((abs(x)-35)/18)**2-((y-84)/15)**2)*max(0,cos(a))
        ridge=exp(-((y-74)/12)**2)
        return (x-8.7*sin(a)*dent, y+ridge*(5*cos(a)**2-3*sin(a)**2),
                z-12*dent+ridge*3*cos(a))

    loft("Fedora",coat,[(87,6,14),(82,15,26),(73,24,35),(69,28,38),
        (72,34,42),(78,39,45),(84,43,48),(90,47,50),(96,49,51),
        (104,52,52),(115,54,53),(137,58,56),(138,56,53)],hat,crown,64,1)

    def rolled(x,y,z,a):
        return x,y+sin(a)**2+2*cos(2*a),z

    loft("Curled brim",coat,[(131,48,48),(134,57,56),(140,73,68),(139,89,78),
        (139,94,80),(142,95,81),(145,92,80),(145,75,70),(143,56,55),(141,49,48)],
        hat,rolled,56,1)
    ribbon='523c30'
    loft("Ribbon",ribbon,[(116,53,52),(117,55,54),(118,55,54),(135,58,57),
         (137,58,57),(138,56,55)],hat,lambda x,y,z,a:(x,y-4*sin(a)**2,z),56)
    # Small folded keeper on the side of the grosgrain band.
    # The band keeper follows the taper of the crown.
    loft("Ribbon fold",ribbon,[(112,1.7,4,54),(114,2.4,5,54),
        (131,2.4,5,57),(133,1.7,4,57)],hat,n=16)
    hat.rotation_euler.x=radians(-13)
    hat.rotation_euler.y=radians(-2)
    hat.location.x-=4/330

    # Fit the hair to the pitched crown in hat space. This keeps the hairline
    # below the rear brim even when the detective looks up or tilts his head.
    bpy.context.view_layer.update()
    into_hat=hat.matrix_world.inverted() @ hair_cap.matrix_world
    from_hat=into_hat.inverted()
    for v in hair_cap.data.vertices:
        local=into_hat @ v.co
        level=130-local.z*330
        radius=local.xy.length*330
        limit=48+min(20,max(0,level-134)*1.4)
        if radius>limit:
            local.x*=limit/radius
            local.y*=limit/radius
            v.co=from_hat @ local
else:
    def lock(name,color,rows):
        return loft(name,color,rows,head,n=18,sub=2)

    # Sculpted locks tuck into the hair cap and curl away at the tips.
    if reporter:
        for s in [-1,1]:
            ball("Loose curls",hair,(38*s,200,-33),(32,28,29),head,18*s)
            ball("Low bun",hair,(24*s,205,-49),(34,30,28),head)
            lock("Temple curl",hair,[(114,10,12,38*s,12),(139,13,18,48*s,10),
                (156,9,16,50*s,11),(178,3,5,49*s,10)])
            cord("Tendril",hair,[(49*s,176,-21),(68*s,193,-22),
                (65*s,212,-18),(59*s,217,-16,.1)],2.5,head)
            ball("Stud",brass,(51*s,191,12),(3,3,5),head)
            cord("Hoop",brass,[(52*s+6*cos(i*pi/8),202+11*sin(i*pi/8),
                14+3*s*cos(i*pi/8)) for i in range(16)],1.55,head,True)
        lock("Fringe",hair,[(102,14,9,11,38),(116,22,11,-5,43),
            (128,18,9,-24,42),(139,12,7,-39,33),(151,1,1,-50,23)])
        lock("Short fringe",hair,[(105,14,12,13,36),(120,17,10,28,37),
            (131,13,8,38,32),(143,1,1,49,22)])
        cap=pivot("Cap",(0,122,0),head)
        def tweed(x,y,z,a):
            pinch=1-.012*cos(8*a)
            return x*pinch,y-3*cos(a),z*pinch
        # Closely spaced sections carry the woven check as vertex colors.
        cap_rows=[(74,5,5),(75,17,17),(78,34,33),(86,49,47),(98,60,56),
                  (109,68,62),(119,70,64),(126,67,60),(132,57,55),(134,51,49)]
        cloth=[sample(cap_rows,i/6) for i in range(54)]+[cap_rows[-1]]
        loft("Houndstooth",coat,cloth,cap,tweed,160,0)
        loft("Hat band",edge,[(123,57,56),(132,59,56),(137,54,52)],cap,n=56)
        ball("Cap button",edge,(0,71,0),(9,6,9),cap)
        for j in range(8):
            a=j*pi/4
            cord("Panel seam",edge,[tweed(w*sin(a),y,d*cos(a),a) for y,w,d in cap_rows],1.05,cap)
        # Low arched peak with stitched binding.
        def peak(x,y,z,a):
            return x,y+.004*x*x+.06*(z-50),z
        loft("Cap peak",light,[(122,34,18,0,46),(123,52,32,0,46),
            (126,54,34,0,46),(129,51,32,0,46),(130,33,20,0,46)],cap,peak,56)
        cap.rotation_euler.y=radians(3)
    else:
        # Graduated bob, with the lighter strands following the side part.
        highlight='302d31'
        lock("Bob",hair,[(78,15,14,0,-7),(84,38,31,0,-7),(95,51,44,0,-7),(114,64,56,0,-8),
            (149,66,58,0,-11),(190,69,46,0,-24),(219,65,38,0,-27),
            (232,54,27,0,-30),(236,34,19,0,-30)])
        for s in [-1,1]:
            lock("Ends",hair,[(145,14,18,48*s,-21),(183,19,29,55*s,-17),
                (207,18,25,56*s,-11),(225,12,19,56*s,-7),(236,1,3,47*s,1)])
            lock("Outer lock",highlight,[(167,6,9,55*s,-20),(198,9,17,65*s,-19),
                (219,5,8,71*s,-16),(227,1,2,68*s,-10)])
            lock("Face framing lock",hair,[(116,8,12,48*s,12),(145,10,17,51*s,16),
                (178,8,15,52*s,20),(205,7,12,54*s,19),(229,1,1,44*s,25)])
        lock("Swept fringe",hair,[(80,10,12,6,4),(90,34,23,-5,22),
            (108,39,21,-16,34),(127,33,14,-26,36),(141,18,10,-41,29),(158,2,2,-57,20)])
        lock("Part",hair,[(88,10,13,23,11),(100,20,21,32,21),
            (121,17,18,46,24),(147,6,11,57,15),(159,1,2,56,13)])
        lock("Forelock",highlight,[(100,10,9,15,38),(115,11,9,12,47),
            (130,7,6,6,48),(142,1,2,-5,49)])
        for j in range(3):
            cord("Silk strand",highlight,[(12,98+j*3,43,.1),(-9,109+j*4,52),
                (-31,124+j*3,49),(-48,137+j*2,36,.05)],1.15,head)
        # Bent temples extend to the ears behind the outer locks.
        for s in [-1,1]:
            def rim(t):
                return s*(26+19*cos(t)),169+19*sin(t),55-4*cos(t)
            cord("Spectacles",ink,[rim(i*pi/12) for i in range(24)],1.17,head,True)
            lens=ball("Lens",glass,(26*s,169,55),(19,19,1.6),head)
            lens.rotation_euler.z=radians(12*s)
            ball("Hinge",brass,(45*s,166,51),(2.5,2.6,2),head)
            cord("Temple",ink,[(45*s,166,51),(53*s,164,35),(56*s,165,9),(53*s,177,-4)],1.6,head)
        cord("Bridge",ink,[(-8,167,59),(0,165,59),(8,167,59)],1.7,head)

loft("Raised collar",coat,[(211,34,31,0,-9),(214,40,36,0,-10),(224,51,40,0,-9),
    (237,58,41,0,-7),(243,60,40,0,-6),(247,54,36,0,-5)],body)
def drape(x,y,z,a):
    # Compression folds adjacent to the belt, with a slight flare at the hem.
    folds=exp(-((y-361)/17)**2)*(2.4*cos(14*a+y*.05)+1.6*sin(9*a))
    folds+=max(0,(y-395)/150)*(1.6*cos(9*a)+sin(15*a))
    return x+sin(a)*folds,y+4*cos(a)*max(0,(y-410)/140),z+cos(a)*folds

trench=loft("Trench",coat,[(223,34,31),(236,56,40),(249,81,48),(276,75,51),
    (284,74,50),(297,71,48),(308,69,47),(320,67,46),(340,63,45),(350,64,45),(358,64,45),(365,62,44),(372,59,42),(386,57,41),(401,69,48),(421,73,51),(450,77,54),(525,88,61),(542,90,62),(544,89,62),
    # Turn the hem back up inside the coat. Trousers extend into this cavity.
    (545,86,59),(542,85,58),(520,82,56),(488,77,52),(465,74,51),
    (460,70,48)],body,drape,64)
shell=surface(trench)
# Shirt and collar wrap around the neck and follow the slope of the shoulders.
loft("Throat",shadow,[(218,22,23,0,11),(233,25,28,0,14),(243,22,29,0,19),(249,14,28,0,20),(251,6,18,0,19)],body)
facing("Shirt",white,[(246,-24,24),(253,-28,28),(281,-14,14),(303,-1,1)],1.7)
if detective:
    facing("Tie",tie,[(254,-5,5),(265,-5,5),(289,-11,11),(300,-1,1)],3.2)
    ball("Knot",tie,(0,257,shell(0,257)+3),(9,10,6),body)


# Back storm flap, vent and center seam.
facing("Storm shield",light,[(235,-43,43),(255,-63,63),(287,-59,59),(300,-1,1)],
       3,side=-1,across=26,steps=7)
seam("Center seam",edge,[(0,299),(0,340),(0,370)],.85,side=-1)
facing("Kick pleat",coat,[(388,-3,1),(440,-4,3),(538,-5,6)],2,side=-1,across=3,steps=10)
seam("Coat closure",edge,[(-24,325),(-27,347),(-28,366),(-29,398),(-30,450),(-30,544)],1.65)
for s in [-1,1]:
    def side(pts):
        return [(x*s,y,z) for x,y,z in pts]
    facing("Collar",white,mirror([(230,22,25),(242,13,28),(250,1,25),(266,14,16)],s),5)
    facing("Storm collar",light,mirror([(226,22,30),(232,24,46),(242,27,60),(252,32,34)],s),7.5)
    if s<0:
        lapel=[(244,24,31),(254,20,34),(272,12,54),(303,-2,1)]
    else:
        lapel=[(244,24,31),(254,20,34),(272,12,54),(296,-3,18),(326,-25,-23)]
    facing("Lapel",light,mirror(lapel,s),4.8 if s<0 else 6.3,across=12,steps=7)
    # A welt is sewn into the shell instead of being laid on a tangent plane.
    facing("Pocket welt",edge,mirror([(397,44,48),(415,52,56),(438,63,67)],s),2.1,across=3)
    for y in (351,414,451) if s>0 or not detective else (351,414):
        x=s*19
        z=shell(x,y)+1
        ball("Horn button",'80603d' if detective else edge,(x,y,z),(6,6,3),body)
        for dx in [-1.4,1.4]:
            ball("Thread",tie,(x+dx,y,z+(2.85 if detective else 2.55)),(.7,.8,.45 if detective else .91),body)
    if detective:
        loft("Wool trousers",trouser,[(434,26,25,36*s),(502,25,24,39*s),(546,24,24,40*s),
            (611,21,22,46*s),(629,21,21,47*s)],None)
        loft("Turn-up",'61503e',[(611,22,23,46*s),(612,23,24,46*s),(628,22,23,47*s),(630,22,23,47*s)])
        shoe=loft("Oxford",leather,[(612,18,18,47*s),(635,21,24,48*s,4),(643,23,36,52*s,15),
            (651,26,43,54*s,20),(660,26,43,55*s,20)])
        outsole=loft("Sole",sole,[(655,26,43,55*s,20),(657,27,44,55*s,20),(665,27,44,55*s,20)])
        for item in (shoe,outsole):
            for v in item.data.vertices:
                v.co.x-=s*v.co.y*.22
        for j in range(3):
            cord("Lace",leather,side([(46+j,635+j*3,28+j*5),(57+j,634+j*3,34+j*5),(68+j,635+j*3,28+j*5)]),.85)
    else:
        # Ankle boots and rolled trouser hems.
        x=s*(33 if not reporter else 26)
        loft("Trousers",trouser,[(446,23,23,x),(526,22,21,x),(602,17,18,x),(620,17,18,x)])
        loft("Turn-up",sole,[(599,18,20,x),(601,19,21,x),(615,19,21,x),(617,18,19,x)])
        shoe=loft("Boot",leather,[(593,14,17,x),(621,16,17,x),(638,14,19,x),
              (648,18,32,x,11),(656,19,39,x,18),(662,19,39,x,18)])
        outsole=loft("Sole",sole,[(658,19,39,x,18),(661,20,40,x,18),(665,20,40,x,18)])
        for item in (shoe,outsole):
            for v in item.data.vertices:
                v.co.x-=s*v.co.y*(.50 if s>0 else .14)

belt=loft("Belt",light,[(367,62,45),(368,65,48),(388,67,50),(390,63,46)],body,n=56)
strap=surface(belt)
def waist(x,y,side=1):
    z=shell(x,y,side)
    if 368<=y<=388:
        return side*max(side*z,side*strap(x,y,side))
    return z

for s in [-1,1]:
    for direction in [-1,1]:
        facing("Belt loop",coat,mirror([(363,36,42),(369,36,42),(387,36,42),(395,36,42)],s),
               2.7,waist,direction,across=3,steps=7)
# The frame sinks into the leather at all four corners.
cord("Buckle",brass,[(x,y,strap(x,y)+1.2) for x,y in [
    (-10,372),(-8,370),(8,370),(11,372),(11,385),(8,387),(-8,387),(-10,385)]],2.6,body,True)
cord("Pin",brass,[(-11,379,49),(0,379,50)],2,body)
facing("Belt tail",light,[(370,10,19),(380,11,29),(388,18,33),(400,24,37),
       (425,30,42),(432,33,43),(435,37,40)],3.3,waist,across=5,steps=6)
for x in [-21,-4]:
    ball("Eyelet",leather,(x,379,strap(x,379)),(1.25,1.25,1),body)

if detective:
    for s in [-1,1]:
        arm=pivot("Arm"+str(s),(s*67,274,0),body)
        bent=s<0
        elbow=-117 if bent else 82
        wrist=-85 if bent else 94
        upper=[(244,11,13,s*64),(256,24,26,s*68),
               (309,24,23,elbow+10 if bent else elbow),(324,25,23,elbow),(333,24,22,elbow,2)]
        if bent:
            sleeve=loft("Sleeve",coat,upper+[(344,25,23,elbow+6,5),(358,23,23,elbow+16,12),
                        (376,22,21,wrist-4,20),(386,21,21,wrist,21)],arm,sub=2)
        else:
            loft("Upper sleeve",coat,upper+[(349,17,17,84,3),(354,8,8,84,3)],arm)
            arm=pivot("Elbow",(82,334,2),arm)
            loft("Forearm",coat,[(316,9,9,82),(326,21,21,82,2),(337,24,24,83,3),
                 (344,23,23,84,5),(350,25,24,85,9),(358,23,23,86,12),
                 (411,22,21,wrist,20),(425,21,21,wrist,21)],arm)
        h=384 if bent else 422
        cx=wrist-10 if bent else wrist-2
        cuff=loft("Cuff",light,[(h-21,24,24,cx,18),(h-20,25,25,cx,18),
            (h-9,25,25,cx,19),(h-8,24,24,cx,19)],arm)
        if bent:
            for v in cuff.data.vertices:
                v.co.z+=(v.co.x-cx/330)*.49
            for v in sleeve.data.vertices:
                if v.co.z<(665-370)/330:
                    v.co.z+=(v.co.x-wrist/330)*.49
        ball("Cuff button",brass,(cx+11*s,h-10,41),(4,4,2),arm)
        cord("Cuff strap",light,[(cx+6*s-3,h-21,43),(cx+6*s+2,h-6,44)],2,arm)
        x=wrist+(11 if bent else -1)
        ball("Wrist",skin,(x-4 if bent else x,h,21),(15,19,15),arm)
        if not bent:
            arm=pivot('WristTurn',(x,h,21),arm)
        ball("Palm",skin,(x,h+13,21),(17,22,16),arm,-25 if bent else 0)
        for j in range(4):
            ball("Finger",skin,(x+s*(10-j*6),h+20+sin(j)*3,24 if bent else 30),(5,9,7),arm,20*s)
        ball("Thumb",skin,(x-s*10,h+12,29 if bent else 36),(7,12,7),arm,25*s)

    # Construct handle, socket, rim and lens in one frame. The grip passes
    # through the fist and its axis is a radius of the lens, even during the lift.
    grip=Vector((93,441,30))
    axis=Vector((-.55,.57,.61)).normalized()
    tangent=axis.cross(Vector((.65,-.18,.74))).normalized()
    normal=tangent.cross(axis).normalized()
    def loupe(along,across=0,depth=0):
        return tuple(grip+axis*along+tangent*across+normal*depth)

    prop=pivot("Loupe",grip,arm)
    cord("Grip",tie,[loupe(-13),loupe(24)],5.3,prop)
    ball("Pommel",brass,loupe(-13),(5.5,5.5,5.5),prop)
    cord("Ferrule",metal,[loupe(22),loupe(35)],6,prop)
    cord("Socket",brass,[loupe(31),loupe(34)],6.5,prop)
    cord("Silver rim",metal,[loupe(62+27*cos(i*pi/12),27*sin(i*pi/12)) for i in range(24)],3.5,prop,True)
    lens=ball("Lens",glass,loupe(62),(26,26,3.5),prop)
    lens.rotation_mode='QUATERNION'
    lens.rotation_quaternion=Vector((0,-1,0)).rotation_difference(Vector((normal.x,-normal.z,-normal.y)))
    head.rotation_euler.y=radians(-5)
    head.rotation_euler.x=radians(-10)
    head.rotation_euler.z=radians(13)
    head.location.x+=4/330
    head.location.z-=2.2/330
else:
    # Sleeves are swept between shoulder, elbow and wrist. The cuff follows
    # the forearm axis, including where the reporter reaches across the notebook.
    def tube(name,color,start,end,profile,parent):
        a,b=Vector(start),Vector(end)
        axis=(b-a).normalized()
        u=axis.cross(Vector((0,0,1))).normalized()
        v=axis.cross(u)
        verts,faces=[],[]
        n=20
        for j,(t,r) in enumerate(profile):
            for i in range(n):
                angle=i*2*pi/n
                verts.append(tuple(a.lerp(b,t)+r*(u*cos(angle)+v*sin(angle))))
                if j:
                    k=j*n+i
                    l=j*n+(i+1)%n
                    faces.append((k-n,k,l,l-n))
        faces.extend([list(range(n)),list(reversed(range(len(verts)-n,len(verts))))])
        return mesh(name,color,verts,faces,parent,1)

    for s in [-1,1]:
        shoulder=(65*s,264,0)
        elbow=(84*s,349,15)
        wrist=(64*s,400,33)
        if reporter:
            elbow=(-84,342,14) if s<0 else (73,353,32)
            wrist=(-61,332,79) if s<0 else (-27,364,84)
        arm=pivot("Arm"+str(s),shoulder,body)
        tube("Upper sleeve",coat,shoulder,elbow,[(-.23,7),(-.12,23),(.21,25),(.88,21),(1.16,18),(1.23,6)],arm)
        ball("Sleeve fold",coat,elbow,(22,22,22),arm)
        tube("Sleeve",coat,elbow,wrist,[(-.14,10),(0,22),(.2,23),(.87,20),(1,21),(1.03,20)],arm)
        tube("Cuff",light,elbow,wrist,[(.72,21),(.74,23),(.91,23),(.93,21)],arm)
        axis=(Vector(wrist)-Vector(elbow)).normalized()
        outward=Vector((-.8,0,.4)) if reporter and s<0 else Vector((0,0,1))
        radial=(outward-axis*outward.dot(axis)).normalized()
        button=Vector(elbow).lerp(Vector(wrist),.82)+radial*22
        ball("Cuff button",edge,button,(5,5,4),arm)
        if not reporter:
            ball("Pocketed hand",skin,(s*59,405,29),(12,13,9),arm,-28*s)
            facing("Pocket flap",coat,mirror([(396,43,45),(407,47,61),(419,52,66),(432,62,65)],s),10,across=6)
        elif s<0:
            ball("Pencil hand",skin,(-64,326,87),(15,17,14),arm)
            for j in range(4):
                ball("Knuckle",skin,(-66+j*4,315+j*6,97),(9,4,5),arm,-14)
            ball("Thumb",skin,(-52,324,98),(6,12,6),arm,-26)
            pencil=pivot("Pencil",(-63,325,94),arm)
            a,b=(-83,280,91),(-47,360,96)
            tube("Cedar",'e4a635',a,b,[(0,3.8),(.04,4),(.86,4),(.89,4)],pencil)
            tube("Eraser",'c36060',a,b,[(-.08,3.5),(-.06,4),(.02,4),(.04,4)],pencil)
            tube("Ferrule",metal,a,b,[(.015,4.4),(.03,4.4),(.09,4.4),(.10,4.4)],pencil)
            tube("Point",'dfb68b',a,b,[(.86,4),(.9,4),(1,.5)],pencil)
            ball("Graphite",ink,b,(1.5,2,1.6),pencil)
        else:
            ball("Writing hand",skin,(-42,363,91),(22,16,14),arm)
            book=pivot("Book",(-68,359,105),arm)
            def sheet(name,color,z,thick):
                bpy.ops.mesh.primitive_cube_add(size=2,location=point(-74,359,z))
                obj=bpy.context.object
                obj.scale=Vector((34,thick,43))/330
                bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
                bevel=obj.modifiers.new("Rounded corners","BEVEL")
                bevel.width=min(2.3,thick*.9)/330
                bevel.segments=3
                finish(obj,name,color,book)
                for f in obj.data.polygons:
                    f.use_smooth=False
            sheet("Cover",edge,100,1.7)
            sheet("Pages",'fff4d8',105,4.5)
            for i in range(7):
                cord("Spiral",ink,[(-102+i*9,316+7*cos(t*pi/6),105+7*sin(t*pi/6))
                     for t in range(12)],1.2,book,True)
            # Curve the fingers around the edge in the notebook's own frame.
            for j in range(4):
                y=364+j*7
                end=-62+2*j
                cord("Finger",skin,[(-35,y,96),(-35,y,105),(-41,y,112),
                     (end+4,y-2,113),(end,y-2,112,.5)],4,book)
                ball("Fingertip",skin,(end+1,y-2,112),(4.4,3.8,3.8),book)
            ball("Palm",skin,(-35,374,95),(12,16,11),book)
            ball("Thumb",skin,(-45,359,95),(7,16,6),book,-32)
            book.rotation_euler.y=radians(-19)
            book.rotation_euler.x=radians(26)
            book.rotation_euler.z=radians(-18)

    # Shorter proportions, with independent head scale to preserve the large ears.
    body.scale=(.866,.87,.87)
    body.location.z-=20/330
    head.scale=(1.09,1.12,1.12)
    head.location.z=140/330
    head.rotation_euler.y=radians(-7 if reporter else 2)
    head.rotation_euler.x=radians(-10)
    head.rotation_euler.z=radians(14 if reporter else 12)

# Keep named object pivots for the web animation and editable curves in the source.
bpy.context.view_layer.update()
(root/'.wrangler').mkdir(exist_ok=True)
bpy.ops.wm.save_as_mainfile(filepath=str(root/'.wrangler'/f'{role}.blend'),compress=True)
# Bake diffuse contact shading into vertex colors. Movable groups remain
# independent, so the browser only needs one draw per finish per joint.
from collections import defaultdict
import subprocess
import os

bpy.ops.object.select_all(action='DESELECT')
for obj in scene.objects:
    if obj.type in {'CURVE','MESH'}:
        obj.select_set(True)
        bpy.context.view_layer.objects.active=obj
bpy.ops.object.convert(target='MESH')
parts=list(bpy.context.selected_objects)
def check_fit(parts):
    # Every component must connect to the torso through actual mesh contacts.
    trees={obj.name:BVHTree.FromPolygons([obj.matrix_world @ v.co for v in obj.data.vertices],
        [list(p.vertices) for p in obj.data.polygons]) for obj in parts}
    required=[('Grip','Palm.001'),('Grip','Ferrule'),('Ferrule','Silver rim'),('Silver rim','Lens'),
                ('Buckle','Belt'),('Belt','Trench'),('Tie','Shirt'),('Lapel','Trench'),('Lapel.001','Trench')]
    if not detective:
        required=[pair for pair in required if pair[0] in ('Buckle','Belt','Lapel','Lapel.001')]
    if reporter:
        required.extend([('Pages','Cover'),('Spiral','Pages'),('Cedar','Pencil hand')])
    elif not detective:
        required.extend([('Bridge','Spectacles'),('Spectacles','Lens'),('Spectacles.001','Lens.001')])
    for a,b in required:
        if not trees[a].overlap(trees[b]):
            raise ValueError(f"No contact between {a} and {b}")
    visited=set()
    pending=['Trench']
    while pending:
        name=pending.pop()
        if name in visited:
            continue
        visited.add(name)
        for other,tree in trees.items():
            if other not in visited and trees[name].overlap(tree):
                pending.append(other)
    missing=sorted(trees.keys()-visited)
    print("Disconnected:",missing)
    if missing:
        raise ValueError(f"Detached parts: {missing}")

check_fit(parts)
verts,faces=[],[]
for obj in parts:
    if obj.name.startswith("Lens"):
        continue
    offset=len(verts)
    verts.extend(obj.matrix_world @ v.co for v in obj.data.vertices)
    faces.extend([i+offset for i in f.vertices] for f in obj.data.polygons)
tree=BVHTree.FromPolygons(verts,faces)
rays=[]
for i in range(32):
    r=((i+.5)/32)**.5
    rays.append(Vector((r*cos(i*2.4),r*sin(i*2.4),(1-r*r)**.5)))

def shade(p,n):
    origin=p+n*.0015
    rot=n.to_track_quat('Z','Y')
    total=0
    for d in rays:
        dist=tree.ray_cast(origin,rot @ d,.128)[3]
        if dist is not None:
            total+=1-dist/.128
    return max(.22,1-.93*total/len(rays))

finishes={}
groups=defaultdict(list)
for obj in parts:
    data=obj.data
    color=data.materials[0].name
    if color==glass:
        continue
    finish_name=('Hardware' if color in (brass,metal) else 'Satin' if color==ribbon else 'Polished' if color in
        (ink,iris,'ffffff') else 'Skin' if color in (skin,leather) or (not detective and color==hair) else 'Matte')
    if finish_name not in finishes:
        mat=bpy.data.materials.new(finish_name)
        mat.use_nodes=True
        shader=mat.node_tree.nodes.get("Principled BSDF")
        shader.inputs["Base Color"].default_value=(1,1,1,1)
        shader.inputs["Roughness"].default_value={'Hardware':.26,'Polished':.4,'Skin':.53,'Satin':.47,'Matte':.78}[finish_name]
        shader.inputs["Metallic"].default_value=.45 if finish_name=='Hardware' else 0
        finishes[finish_name]=mat
    data.materials[0]=finishes[finish_name]
    rgb=[(int(color[i:i+2],16)/255)**2.2 for i in (0,2,4)]
    layers=data.color_attributes
    layer=layers.new(name='Tint',type='BYTE_COLOR',domain='POINT')
    layers.active_color=layer
    matrix=obj.matrix_world
    normal=matrix.to_3x3().inverted().transposed()
    for v in data.vertices:
        p=matrix @ v.co
        value=1 if obj.name.startswith(('Catchlight','Glint','Reflection')) else shade(p,(normal @ v.normal).normalized())
        # Avoid sharply interpolated occlusion streaks below narrow trim.
        if obj.name.startswith(('Sclera','Limbal','Pupil','Iris')):
            value=.34+.66*value
        if obj.name=='Trench':
            value=.45+.55*value
            if (665-v.co.z*330)>456 and v.co.xy.dot(v.normal.xy)<0:
                value*=.4
        if obj.name.startswith(('Brow','Limbal','Lash','Iris')):
            value=.6+.4*value
        tint=[channel*value for channel in rgb]
        if obj.name.startswith(('Bob','Swept','Forelock','Part','Ends','Outer lock','Face framing')):
            tint=[c*1.32 for c in tint]
        if obj.name=='Houndstooth':
            row,col=divmod(v.index,160)
            stripe=(.62 if col%4==0 else 1)*(.68 if row%4==0 else 1)
            tint=[c*stripe*f for c,f in zip(tint,(.84,.96,1.12))]
        if obj.name=='Fedora':
            x,z,h=v.co*330
            inset=exp(-((abs(x)-29)/17)**2-((665-h-84)/14)**2) if z<0 else 0
            # Use a smooth gradient where the band meets the felt. The ribbon's
            # contact shadow otherwise projects triangles up the sparse crown.
            height=665-h
            contact=exp(-((height-118)/5)**2)
            crease=exp(-((height-84)/11)**2)
            tint=[channel*(1-.42*inset)*(1-.08*contact)*(1-.55*crease*(1-value)) for channel in rgb]
        if obj.name=='Face':
            x,z,y=v.co*330
            y=665-y
            if z<0:
                cheek=exp(-((abs(x)-30)/15)**2-((y-190)/12)**2)
                mouth=y-smile_line(x)
                lips=exp(-(abs(x)/21)**4)
                upper=lips*exp(-((mouth+1.9)/2.5)**2)
                lower=lips*exp(-((mouth-3.2)/2.9)**2)
                tint[0]*=1+(.1 if detective else .17)*cheek-.28*upper+.33*lower
                tint[1]*=1-.025*cheek-.37*upper+.15*lower
                tint[2]*=1-.18*upper+.09*lower
                if not detective:
                    tint[1]*=1-.16*cheek-.25*lower
                    tint[2]*=1-.05*cheek-.15*lower
                # Warm reflected light on the cheeks, occlusion under the brim.
                lightness=(1-.27*exp(-((y-192)/3)**2-(x/14)**2)
                    -.19*exp(-((y-137)/15)**2)+.1*cheek)
                tint=[c*lightness for c in tint]
        layer.data[v.index].color=(*tint,1)
    groups[obj.parent].append(obj)

for parent,items in groups.items():
    bpy.ops.object.select_all(action='DESELECT')
    for obj in items:
        obj.select_set(True)
    bpy.context.view_layer.objects.active=items[0]
    bpy.ops.object.join()
    items[0].name=(parent.name if parent else 'Legs')+' geometry'

raw=root/'.wrangler'/f'{role}-raw.glb'
bpy.ops.export_scene.gltf(filepath=str(raw),export_texcoords=False,
    export_vertex_color='ACTIVE',export_animations=False,export_yup=True)
pack=root/'node_modules'/'.bin'/('gltfpack.cmd' if os.name=='nt' else 'gltfpack')
subprocess.run([str(pack),'-i',str(raw),'-o',str(root/'public'/'media'/f'{role}.glb'),
    '-kn','-si','0.37','-se','0.002','-vp','16','-v'],check=True)
