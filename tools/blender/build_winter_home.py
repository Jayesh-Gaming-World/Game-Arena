"""Game Arena home screen art. See winter_art.py for the models."""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from winter_art import *  # noqa: E402,F403


def ornaments():
    # Each canvas is 4:5, matching the side ornament slots on the home screen.
    for style in ("red", "blue", "green"):
        reset()
        studio()
        key_lights()
        bauble(0, -0.2, 0.86, style)
        render("orb-%s.png" % style, (0, 0.02), 2.0, 2.5, 440, 220)



def log_and_snow(half, z, r):
    wood = mat("bark", (0.2, 0.09, 0.035), 0.65)
    t = wood.node_tree
    coord, mapping, tex, ramp, bump = (t.nodes.new(n) for n in ("ShaderNodeTexCoord", "ShaderNodeMapping", "ShaderNodeTexNoise", "ShaderNodeValToRGB", "ShaderNodeBump"))
    mapping.inputs["Scale"].default_value = (0.3, 7, 7)
    tex.inputs["Scale"].default_value, tex.inputs["Detail"].default_value = 3, 8
    ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[0].color = 0.38, (0.035, 0.013, 0.005, 1)
    ramp.color_ramp.elements[1].position, ramp.color_ramp.elements[1].color = 0.66, (0.27, 0.12, 0.045, 1)
    bump.inputs["Strength"].default_value, bump.inputs["Distance"].default_value = 1.0, 0.14
    bsdf = t.nodes["Principled BSDF"]
    t.links.new(coord.outputs["Object"], mapping.inputs["Vector"])
    t.links.new(mapping.outputs["Vector"], tex.inputs["Vector"])
    t.links.new(tex.outputs["Fac"], ramp.inputs["Fac"])
    t.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    t.links.new(tex.outputs["Fac"], bump.inputs["Height"])
    t.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    tube([(-half - 1, 0, z), (half + 1, 0, z)], r, wood, 1, 12)
    blobs = []
    x = -half - 0.5
    while x < half + 0.5:
        lift = 0.05 * noise.noise(Vector((x * 1.2, 0, 0)))
        big = 0.19 + 0.09 * noise.noise(Vector((x * 2.3, 5, 0)))
        blobs.append((Vector((x, -0.02, z + r * 0.82 + lift)), big, 0.8))
        blobs.append((Vector((x + 0.04, -r * 0.7, z + r * 0.56 + lift)), big * 0.62, 0.8))
        drip = noise.noise(Vector((x * 2.9, 9, 0)))
        if drip > 0.18:
            for k in range(3):
                blobs.append((Vector((x, -r * 1.0, z + r * 0.35 - k * drip * 0.14)), 0.085 - k * 0.018, 1.0))
        x += 0.09
    fused_snow(blobs, 0.028)


def cord(x, top, bottom, y=-0.3):
    tube([(x, y, top), (x, y, bottom)], 0.013, gold_mat(), 1, 3)
    z = top - 0.16
    while z > bottom + 0.1:
        sphere((x, y, z), 0.028, gold_mat(), subdiv=2)
        z -= 0.24


def beam():
    reset()
    studio()
    key_lights()
    top = 4.34 / 2
    z = top - 0.55
    log_and_snow(10, z, 0.24)
    xs = [-9.6 + i * 2.4 for i in range(9)]
    for i, x in enumerate(xs):
        base = Vector((x, -0.25, z - 0.1))
        bough(base, (-1, 0, -0.2), 1.05)
        bough(base, (1, 0, -0.2), 1.05)
        bough(base + Vector((0, -0.05, 0)), (random.uniform(-0.6, 0.6), 0, -1), 0.6)
        pinecone(x - 0.17, z - 0.42, 0.17, -0.5, False)
        pinecone(x + 0.19, z - 0.32, 0.15, -0.45, False)
        berries((x, -0.55, z - 0.17), 0.075)
    # Hanging decorations between the swags: (kind, style, how far below the log).
    hang = [("lantern", None, 0.95), ("bauble", "red", 0.95), ("star", "gold", 1.5), ("bauble", "blue", 1.75), ("cone", None, 0.8), ("bauble", "gold", 1.3)]
    for i in range(16):
        x = -9.0 + i * 1.2
        kind, style, drop = hang[i % 6]
        if i >= 6 and kind == "bauble":
            style = {"red": "green", "blue": "red", "gold": "silver"}[style] if i < 12 else style
        if kind == "star" and i >= 6 and i < 12:
            style = "silver"
        zz = z - drop
        height = {"lantern": 0.66, "bauble": 0.5, "star": 0.45, "cone": 0.3}[kind]
        cord(x, z - 0.2, zz + height)
        if kind == "lantern":
            lantern(x, zz, 0.25, -0.3)
        elif kind == "bauble":
            bauble(x, zz, 0.31, style, -0.3)
        elif kind == "star":
            star(x, zz, 0.38, style, -0.3)
        else:
            pinecone(x, zz, 0.27, -0.3, True)
    render("snow-beam.png", (0, 0), 20, 4.34, 2880, 96)


def caps():
    for name, seed in (("a", 3), ("b", 11)):
        reset()
        random.seed(seed)
        studio()
        sun(2.0, (1.0, 0.94, 0.86), 45, -30)
        sun(1.0, (0.6, 0.75, 1.0), 120, 30)
        blobs = []
        x = -3.1
        while x <= 3.1:
            swell = noise.noise(Vector((x * 1.4, seed, 0)))
            r = 0.17 + 0.09 * swell
            blobs.append((Vector((x, 0, 0.3)), r, 0.75))
            drip = noise.noise(Vector((x * 2.2, seed * 3, 0)))
            if drip > 0.12:
                for k in range(4):
                    blobs.append((Vector((x, -0.02, 0.22 - k * drip * 0.14)), 0.1 - k * 0.016, 1.0))
            x += 0.1
        fused_snow(blobs, 0.03)
        render("snow-cap-%s.png" % name, (0, 0.06), 6.0, 0.9, 600, 96)


def title():
    reset()
    studio(0.75)
    sun(1.8, (1.0, 0.92, 0.78), 42, -28)
    sun(1.2, (0.7, 0.82, 1.0), 120, 30)
    font = bpy.data.fonts.load(FONT)

    def text(body, material, y, extrude, bevel, offset=0.0):
        curve = bpy.data.curves.new("title", "FONT")
        curve.body, curve.font, curve.size, curve.align_x, curve.align_y = body, font, 1.6, "CENTER", "CENTER"
        curve.extrude, curve.bevel_depth, curve.bevel_resolution, curve.offset = extrude, bevel, 4, offset
        curve.space_character = 1.04
        curve.materials.append(material)
        o = link(bpy.data.objects.new("title", curve))
        o.location, o.rotation_euler = (0, y, 0), (math.pi / 2, 0, 0)
        return o

    gold = mat("title_gold", (1.0, 0.66, 0.2), 0.24, 0.95, emit=(1.0, 0.58, 0.14), power=0.32)
    red = mat("title_red", (0.42, 0.01, 0.02), 0.22, 0.4, coat=1.0)
    deep = mat("title_deep", (0.02, 0.012, 0.03), 0.4, 0.3)
    front = text("Game Arena", gold, -0.16, 0.08, 0.028)
    text("Game Arena", red, 0.06, 0.1, 0.02, 0.055)
    text("Game Arena", deep, 0.28, 0.08, 0.02, 0.1)
    # Settle snow on every upward facing ledge of the letters.
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(front.evaluated_get(graph))
    mesh.transform(front.matrix_world)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    from mathutils.bvhtree import BVHTree
    tree = BVHTree.FromBMesh(bm)
    xs = [v.co.x for v in bm.verts]
    zs = [v.co.z for v in bm.verts]
    left, right, high = min(xs), max(xs), max(zs)
    blobs = []
    x = left
    while x <= right:
        hit = tree.ray_cast(Vector((x, -0.17, high + 1)), Vector((0, 0, -1)))
        if hit[0] is not None and hit[0].z > 0.12:
            size = 0.038 + 0.022 * noise.noise(Vector((x * 4, 0, 0)))
            blobs.append((Vector((x, -0.22, hit[0].z + size * 0.2)), size, 0.8))
        x += 0.022
    bm.free()
    fused_snow(blobs, 0.014)
    half = (right - left) / 2
    for side in (-1, 1):
        cx = side * (half + 0.75)
        bough((cx - side * 0.1, 0, -0.1), (side, 0, 0.25), 0.75, 1.0, 0.3)
        bough((cx - side * 0.1, 0, -0.1), (-side * 0.3, 0, -1), 0.45, 1.0, 0.1, False)
        bough((cx - side * 0.1, 0, -0.1), (side * 0.6, 0, -0.6), 0.55, 1.0, 0.2, False)
        star(cx - side * 0.12, -0.02, 0.36, "gold", -0.35)
    span = (half + 1.75) * 2
    render("title.png", (0, 0.05), span, 2.0, 1600, 128)
    print("TITLE_ASPECT", span / 2.0)


def backdrop():
    reset()
    scene = bpy.context.scene
    world = bpy.data.worlds.new("sky")
    scene.world = world
    world.use_nodes = True
    t = world.node_tree
    coord, sep, ramp, mapping, wave, fall, color_add = (t.nodes.new(n) for n in ("ShaderNodeTexCoord", "ShaderNodeSeparateXYZ", "ShaderNodeValToRGB", "ShaderNodeMapping", "ShaderNodeTexNoise", "ShaderNodeMapRange", "ShaderNodeMix"))
    t.links.new(coord.outputs["Generated"], sep.inputs[0])
    t.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
    stops = ramp.color_ramp.elements
    stops[0].position, stops[0].color = 0.0, (0.085, 0.16, 0.27, 1)
    stops[1].position, stops[1].color = 0.45, (0.004, 0.006, 0.022, 1)
    for position, color in ((0.07, (0.055, 0.105, 0.22, 1)), (0.2, (0.016, 0.03, 0.095, 1))):
        stops.new(position).color = color
    # Aurora: soft green curtains, stretched noise fading in above the horizon.
    mapping.inputs["Scale"].default_value = (2.6, 2.6, 7.0)
    t.links.new(coord.outputs["Generated"], mapping.inputs["Vector"])
    t.links.new(mapping.outputs["Vector"], wave.inputs["Vector"])
    wave.inputs["Scale"].default_value, wave.inputs["Detail"].default_value, wave.inputs["Distortion"].default_value = 1.0, 3, 1.2
    fall.interpolation_type = "SMOOTHSTEP"
    fall.inputs["From Min"].default_value, fall.inputs["From Max"].default_value = 0.52, 0.72
    t.links.new(wave.outputs["Fac"], fall.inputs["Value"])
    color_add.data_type, color_add.blend_type, color_add.clamp_factor = "RGBA", "ADD", True
    t.links.new(fall.outputs["Result"], color_add.inputs["Factor"])
    t.links.new(ramp.outputs["Color"], color_add.inputs["A"])
    color_add.inputs["B"].default_value = (0.012, 0.15, 0.11, 1)
    t.links.new(color_add.outputs["Result"], t.nodes["Background"].inputs["Color"])

    cam_z = 4.0

    def place(depth, sx, sy):
        """World position that lands at screen fraction (sx, sy from the top) at this depth."""
        width = depth * 36 / 35
        return Vector(((sx - 0.5) * width, depth - 30, cam_z + (0.68 - sy) * width * 0.625))

    def moon_mat():
        m = mat("moon", (0.0, 0.0, 0.0), 1.0, emit=(1.0, 0.95, 0.8), power=1.0)
        t = m.node_tree
        tex, ramp = t.nodes.new("ShaderNodeTexNoise"), t.nodes.new("ShaderNodeValToRGB")
        tex.inputs["Scale"].default_value, tex.inputs["Detail"].default_value = 0.55, 5
        t.links.new(t.nodes.new("ShaderNodeNewGeometry").outputs["Position"], tex.inputs["Vector"])
        ramp.color_ramp.elements[0].position, ramp.color_ramp.elements[0].color = 0.4, (0.38, 0.4, 0.42, 1)
        ramp.color_ramp.elements[1].position, ramp.color_ramp.elements[1].color = 0.66, (0.93, 0.88, 0.72, 1)
        t.links.new(tex.outputs["Fac"], ramp.inputs["Fac"])
        t.links.new(ramp.outputs["Color"], t.nodes["Principled BSDF"].inputs["Emission Color"])
        return m

    # Stars and moon.
    star_mats = [mat("star%d" % i, c, 1.0, emit=c, power=p) for i, (c, p) in enumerate((((0.8, 0.86, 1.0), 2.2), ((1.0, 0.9, 0.75), 1.4), ((0.7, 0.8, 1.0), 0.8)))]
    for _ in range(520):
        sphere(place(200, random.uniform(-0.02, 1.02), random.random() ** 1.3 * 0.55), random.uniform(0.07, 0.17) * (2.0 if random.random() < 0.03 else 1), random.choice(star_mats), subdiv=1)
    sphere(place(180, 0.875, 0.36), 3.1, moon_mat(), subdiv=6)

    # Mountain ranges.
    def range_(depth, base_y, peak_y, seed, color, snow_color):
        rock = mat("rock%d" % seed, color, 0.9, emit=color, power=0.35)
        cap = mat("cap%d" % seed, snow_color, 0.8, emit=snow_color, power=0.18)
        bm = bmesh.new()
        columns, rows = 420, 30
        grid = []
        base, peak = place(depth, 0.5, base_y).z, place(depth, 0.5, peak_y).z
        heights = []
        for i in range(columns + 1):
            sx = -0.1 + 1.2 * i / columns
            n = noise.fractal(Vector((sx * 4.2 + seed, seed * 1.7, 0)), 0.6, 2.1, 6)
            heights.append(base + (peak - base) * max(0.12, min(1.15, 0.55 + n * 0.55)))
        for i in range(columns + 1):
            x = place(depth, -0.1 + 1.2 * i / columns, 0.5).x
            column = []
            for j in range(rows + 1):
                f = j / rows
                z = -3 + (heights[i] + 3) * f
                column.append(bm.verts.new((x, depth - 30 - (1 - f) * 6 + noise.noise(Vector((x * 0.25, z * 0.25, seed))) * 2.5, z)))
            grid.append(column)
        snowline = []
        for i in range(columns):
            for j in range(rows):
                face = bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
                c = face.calc_center_median()
                line = heights[i] - (heights[i] - base) * (0.3 + 0.28 * noise.noise(Vector((c.x * 0.22, c.z * 0.4, seed))))
                face.material_index = 1 if c.z > line else 0
        o = mesh_object("mountain", bm, rock, False)
        o.data.materials.append(cap)

    range_(150, 0.71, 0.43, 4, (0.028, 0.05, 0.12), (0.2, 0.3, 0.55))
    range_(105, 0.74, 0.55, 9, (0.014, 0.028, 0.072), (0.14, 0.22, 0.44))

    # Snowy pines.
    pine = mat("pine", (0.006, 0.042, 0.036), 0.85)
    powder = mat("powder", (0.55, 0.66, 0.85), 0.6, emit=(0.3, 0.45, 0.8), power=0.06)
    bark = mat("trunk", (0.04, 0.02, 0.012), 0.9)

    def tree_mesh(seed):
        random.seed(seed)
        green, white = bmesh.new(), bmesh.new()

        def frond(bm, a, z, length, width, droop, lift):
            out = Vector((math.cos(a), math.sin(a), 0))
            side = Vector((-out.y, out.x, 0))
            rows = []
            for i in range(8):
                f = i / 7
                w = width * (1 - f) * (0.55 + 0.45 * math.sin(math.pi * min(1, f * 1.6))) * (1.0 if i % 2 else 0.55)
                p = out * (length * f) + Vector((0, 0, z - droop * length * f ** 1.4 + lift + 0.06 * length * max(0, f - 0.7) * 3))
                rows.append((bm.verts.new(p + side * w - Vector((0, 0, w * 0.4))), bm.verts.new(p + Vector((0, 0, w * 0.15))), bm.verts.new(p - side * w - Vector((0, 0, w * 0.4)))))
            for p, q in zip(rows, rows[1:]):
                bm.faces.new((p[0], q[0], q[1], p[1]))
                bm.faces.new((p[1], q[1], q[2], p[2]))

        tiers = 19
        for tier in range(tiers):
            f = tier / (tiers - 1)
            z = 0.55 + f * 5.1
            length = 1.9 * (1 - f) ** 0.85 + 0.22
            count = 13
            for k in range(count):
                a = TAU * k / count + tier * 0.55 + random.uniform(-0.15, 0.15)
                reach = length * random.uniform(0.82, 1.14)
                frond(green, a, z, reach, reach * 0.24, 0.52, 0)
                if random.random() < 0.72:
                    frond(white, a, z, reach * random.uniform(0.6, 0.88), reach * 0.13, 0.52, 0.07)
        lathe_parts = []
        data = []
        for bm, material in ((green, pine), (white, powder)):
            o = mesh_object("tree", bm, material, False)
            lathe_parts.append(o)
        lathe_parts.append(lathe([(0.2, 0), (0.12, 1.5), (0.03, 5.6), (0, 5.9)], bark, segs=10))
        for o in lathe_parts:
            data.append(o.data)
            bpy.data.objects.remove(o)
        return data

    trees = [tree_mesh(s) for s in (21, 22, 23)]
    random.seed(5)

    def plant(pos, height, which):
        for data in trees[which]:
            o = link(bpy.data.objects.new("pine", data))
            o.location = pos
            o.scale = (height / 6,) * 3
            o.rotation_euler = (0, 0, random.uniform(0, TAU))

    # Far forest line across the whole view.
    for i in range(230):
        sx = random.uniform(-0.06, 1.06)
        depth = random.uniform(62, 85)
        edge = abs(sx - 0.5) * 2
        p = place(depth, sx, 0.5)
        plant((p.x, p.y, -0.6), random.uniform(2.6, 4.4) * (1 + edge * 0.5), i % 3)
    # Taller stands framing both sides.
    for side in (-1, 1):
        for sx, depth, sy_top in ((0.02, 40, 0.34), (0.085, 47, 0.45), (0.145, 52, 0.56), (0.19, 56, 0.66), (-0.025, 33, 0.41), (0.055, 37, 0.55), (0.12, 43, 0.67), (0.2, 50, 0.71), (0.235, 58, 0.69)):
            x = sx if side < 0 else 1 - sx
            p = place(depth, x + random.uniform(-0.012, 0.012), sy_top)
            plant((p.x, p.y, -0.3), (p.z + 0.3) * 6 / 5.9, random.randrange(3))

    # Rolling snow ground.
    ground_mat = mat("ground", (0.5, 0.6, 0.82), 0.55, bump=0.35, bump_scale=2.2)
    bm = bmesh.new()
    nx, ny = 320, 240
    grid = []
    for i in range(nx + 1):
        x = -70 + 140 * i / nx
        column = []
        for j in range(ny + 1):
            y = -20 + 80 * (j / ny) ** 1.3
            roll = noise.noise(Vector((x * 0.09, y * 0.11, 0))) * 0.75 + noise.noise(Vector((x * 0.3, y * 0.3, 2))) * 0.18
            column.append(bm.verts.new((x, y, roll - 0.35)))
        grid.append(column)
    for i in range(nx):
        for j in range(ny):
            bm.faces.new((grid[i][j], grid[i + 1][j], grid[i + 1][j + 1], grid[i][j + 1]))
    mesh_object("ground", bm, ground_mat)

    def warm_light(pos, energy, size=0.3, color=(1.0, 0.5, 0.14)):
        data = bpy.data.lights.new("warm", "POINT")
        data.color, data.energy, data.shadow_soft_size = color, energy, size
        link(bpy.data.objects.new("warm", data)).location = pos

    def block(center, size, material, bevel=0.03):
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1)
        bmesh.ops.scale(bm, vec=size, verts=bm.verts)
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=2, affect="EDGES")
        bmesh.ops.translate(bm, vec=center, verts=bm.verts)
        return mesh_object("block", bm, material)

    # Log cabin with lit windows, lower left.
    logs = mat("cabinwood", (0.17, 0.07, 0.025), 0.75, bump=0.8, bump_scale=9)
    glow = mat("window", (1.0, 0.6, 0.2), 0.5, emit=(1.0, 0.5, 0.13), power=2.6)
    frame = mat("winframe", (0.05, 0.022, 0.01), 0.7)
    c = place(31, 0.064, 0.5)
    cx, cy = c.x, c.y
    for k in range(10):
        z = 0.1 + k * 0.27
        tube([(cx - 2.0, cy - 1.2, z), (cx + 2.0, cy - 1.2, z)], 0.15, logs, 1, 6)
        for sx in (-1.8, 1.8):
            tube([(cx + sx, cy - 1.45, z + 0.12), (cx + sx, cy + 1.2, z + 0.12)], 0.14, logs, 1, 6)
    block((cx, cy, 1.35), (3.6, 2.2, 2.7), logs)
    gable = bmesh.new()
    pts = [gable.verts.new(p) for p in ((cx - 1.9, cy - 1.22, 2.7), (cx + 1.9, cy - 1.22, 2.7), (cx, cy - 1.22, 4.1))]
    gable.faces.new(pts)
    mesh_object("gable", gable, logs, False)
    for side in (-1, 1):
        roof = bmesh.new()
        quad = [roof.verts.new(p) for p in ((cx, cy - 1.75, 4.35), (cx + side * 2.55, cy - 1.75, 2.55), (cx + side * 2.55, cy + 1.6, 2.55), (cx, cy + 1.6, 4.35))]
        roof.faces.new(quad)
        o = mesh_object("roof", roof, frame, False)
        o.modifiers.new("thick", "SOLIDIFY").thickness = 0.14
        blobs = []
        for i in range(34):
            f = i / 33
            for y in (cy - 1.72, cy - 1.35, cy - 0.9, cy - 0.3, cy + 0.4, cy + 1.1):
                blobs.append((Vector((cx + side * 2.5 * f, y, 4.45 - 1.8 * f)), 0.19, 0.75))
        fused_snow(blobs, 0.07)
    for wx in (-1.05, 1.05):
        block((cx + wx, cy - 1.36, 1.45), (0.86, 0.08, 0.95), glow)
        block((cx + wx, cy - 1.42, 1.45), (0.07, 0.05, 0.95), frame, 0.01)
        block((cx + wx, cy - 1.42, 1.45), (0.86, 0.05, 0.07), frame, 0.01)
        for dz in (-0.52, 0.52):
            block((cx + wx, cy - 1.42, 1.45 + dz), (1.0, 0.1, 0.1), frame, 0.02)
        for dx in (-0.47, 0.47):
            block((cx + wx + dx, cy - 1.42, 1.45), (0.09, 0.1, 1.1), frame, 0.02)
        fused_snow([(Vector((cx + wx + d * 0.1, cy - 1.5, 0.96)), 0.11, 0.7) for d in range(-4, 5)], 0.05)
    block((cx, cy - 1.36, 0.85), (0.72, 0.1, 1.55), frame)
    block((cx + 1.15, cy, 3.9), (0.45, 0.45, 1.3), mat("brick", (0.2, 0.05, 0.03), 0.9, bump=0.9, bump_scale=8))
    sphere((cx + 1.15, cy, 4.62), 0.34, powder, (1, 1, 0.45), 0.2)
    round_glow = bmesh.new()
    bmesh.ops.create_circle(round_glow, cap_ends=True, radius=0.27, segments=32, matrix=Matrix.Translation((cx, cy - 1.28, 3.15)) @ Matrix.Rotation(math.pi / 2, 4, "X"))
    mesh_object("attic", round_glow, glow, False)
    warm_light((cx - 1.0, cy - 2.6, 1.3), 120)
    warm_light((cx + 1.2, cy - 2.6, 1.3), 120)

    # Snowman and wrapped presents, lower right.
    s = place(27, 0.945, 0.5)
    sx_, sy_ = s.x, s.y
    body = mat("snowman", (0.7, 0.78, 0.92), 0.55, bump=0.5, bump_scale=14)
    for z, r in ((0.6, 0.82), (1.75, 0.58), (2.6, 0.4)):
        sphere((sx_, sy_, z), r, body, lumpy=0.03, subdiv=5)
    coal = mat("coal", (0.012, 0.012, 0.015), 0.35)
    for dx in (-0.14, 0.14):
        sphere((sx_ + dx, sy_ - 0.37, 2.72), 0.055, coal)
    for z in (1.55, 1.82, 2.09):
        sphere((sx_, sy_ - 0.56, z), 0.07, coal)
    lathe([(0, 0), (0.09, 0), (0, 0.55)], mat("carrot", (0.9, 0.24, 0.01), 0.5), segs=24).matrix_world = Matrix.Translation((sx_, sy_ - 0.38, 2.57)) @ Matrix.Rotation(math.pi / 2, 4, "X")
    scarf = mat("scarf", (0.55, 0.012, 0.025), 0.8, bump=0.8, bump_scale=30)
    tube([(sx_ + math.cos(TAU * i / 40) * 0.42, sy_ + math.sin(TAU * i / 40) * 0.42, 2.25 + 0.04 * math.sin(TAU * i / 40 * 2)) for i in range(41)], 0.12, scarf, 1, 6)
    tube([(sx_ + 0.28, sy_ - 0.36, 2.22), (sx_ + 0.42, sy_ - 0.56, 1.8), (sx_ + 0.4, sy_ - 0.66, 1.4)], 0.11, scarf, 0.9, 6)
    hat = mat("hat", (0.02, 0.02, 0.028), 0.55)
    lathe([(0.52, 0), (0.52, 0.06), (0.3, 0.07), (0.3, 0.58), (0, 0.6)], hat, (sx_, sy_, 2.9), 48)
    lathe([(0.31, 0.09), (0.31, 0.21)], scarf, (sx_, sy_, 2.9), 48)
    arm = mat("trunk", (0.04, 0.02, 0.012), 0.9)
    for side in (-1, 1):
        tube([(sx_ + side * 0.45, sy_, 1.9), (sx_ + side * 1.05, sy_ - 0.1, 2.25), (sx_ + side * 1.35, sy_ - 0.15, 2.65)], 0.055, arm, 0.45, 4)
        tube([(sx_ + side * 1.05, sy_ - 0.1, 2.25), (sx_ + side * 1.45, sy_ - 0.12, 2.3)], 0.03, arm, 0.5, 3)
    ribbon = gold_mat()
    for dx, size, color in ((-1.2, 0.72, (0.5, 0.012, 0.025)), (-1.85, 0.5, (0.012, 0.2, 0.09)), (1.05, 0.55, (0.02, 0.09, 0.45))):
        wrap = mat("wrap%d" % int(size * 100), color, 0.3, 0.35, coat=0.6)
        px, py = sx_ + dx, sy_ - 0.6
        block((px, py, size / 2), (size, size, size), wrap, 0.04)
        block((px, py, size / 2), (size * 0.16, size * 1.02, size * 1.02), ribbon, 0.01)
        block((px, py, size / 2), (size * 1.02, size * 1.02, size * 0.16), ribbon, 0.01)
        ribbon_bow(px, py - size * 0.2, size * 1.08, size * 0.55, ribbon)
    warm_light((sx_ - 1.5, sy_ - 3.0, 2.2), 90, 0.6, (1.0, 0.68, 0.38))

    sun(1.5, (0.55, 0.68, 1.0), 48, 38, 3)
    sun(0.35, (0.4, 0.5, 0.9), 70, -50, 20)

    cam = bpy.data.cameras.new("cam")
    cam.lens, cam.sensor_width, cam.shift_y, cam.clip_end = 35, 36, 0.18 * 0.625, 600
    o = link(bpy.data.objects.new("cam", cam))
    o.location, o.rotation_euler = (0, -30, cam_z), (math.pi / 2, 0, 0)
    scene.camera = o
    write("night-backdrop.jpg", 2400, 1500, 96, False, True)


targets = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else ["ornaments", "beam", "caps", "title", "backdrop"]
for target in targets:
    globals()[target]()
