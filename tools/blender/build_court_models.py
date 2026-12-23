"""Build Mini-Basketball court models in Blender and export glTF binaries.

Game space is Y-up: X is left/right, Y is up, Z runs from the free-throw line
toward the hoop. Blender is Z-up, so each game point (x, y, z) is stored as
(x, -z, y). The glTF exporter's Y-up conversion then restores game space.
"""

from __future__ import annotations

import math
import os
import sys

import bpy
from mathutils import Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "client", "assets", "models")
HOOP_Y = 3.05
RIM_RADIUS = 0.23
BALL_RADIUS = 0.12


def game_point(x: float, y: float, z: float) -> Vector:
    return Vector((x, -z, y))


def clear_scene() -> None:
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.curves, bpy.data.materials, bpy.data.images):
        for item in list(block):
            block.remove(item)


def material(name: str, color: tuple[float, float, float], roughness: float, metalness: float = 0.0, alpha: float = 1.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1.0)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metalness
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = alpha
        mat.blend_method = "BLEND"
    return mat


def assign(obj, mat) -> None:
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)


def select_only(obj) -> None:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def apply_scale(obj) -> None:
    select_only(obj)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)


def shade_smooth(obj) -> None:
    mesh = obj.data
    if hasattr(mesh, "shade_smooth"):
        mesh.shade_smooth()
        return
    for polygon in mesh.polygons:
        polygon.use_smooth = True


def add_box(name: str, center: tuple[float, float, float], size: tuple[float, float, float], mat) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=game_point(*center))
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0], size[2], size[1])
    apply_scale(obj)
    assign(obj, mat)
    return obj


def add_cylinder(
    name: str,
    center: tuple[float, float, float],
    radius: float,
    depth: float,
    mat,
    vertices: int = 32,
    radius2: float | None = None,
) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices,
        radius=radius,
        depth=depth,
        location=game_point(*center),
    )
    obj = bpy.context.active_object
    obj.name = name
    if radius2 is not None and radius > 0:
        obj.scale = (1.0, 1.0, 1.0)
        # Taper by editing the top ring after a cone-like replacement.
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="DESELECT")
        bpy.ops.object.mode_set(mode="OBJECT")
        for vert in obj.data.vertices:
            if vert.co.z > 0:
                factor = radius2 / radius
                vert.co.x *= factor
                vert.co.y *= factor
    shade_smooth(obj)
    assign(obj, mat)
    return obj


def add_uv_sphere(name: str, center: tuple[float, float, float], radius: float, mat, segments: int = 48, rings: int = 24):
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=segments,
        ring_count=rings,
        radius=radius,
        location=game_point(*center),
    )
    obj = bpy.context.active_object
    obj.name = name
    shade_smooth(obj)
    assign(obj, mat)
    return obj


def add_torus(
    name: str,
    center: tuple[float, float, float],
    major: float,
    minor: float,
    mat,
    major_seg: int = 48,
    minor_seg: int = 16,
    axis: str = "y",
) -> bpy.types.Object:
    bpy.ops.mesh.primitive_torus_add(
        major_radius=major,
        minor_radius=minor,
        major_segments=major_seg,
        minor_segments=minor_seg,
        location=game_point(*center),
    )
    obj = bpy.context.active_object
    obj.name = name
    if axis == "y":
        obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    elif axis == "x":
        obj.rotation_euler = (0.0, math.radians(90.0), 0.0)
    select_only(obj)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=False)
    shade_smooth(obj)
    assign(obj, mat)
    return obj


def add_curve(name: str, points: list[tuple[float, float, float]], radius: float, mat, cyclic: bool = False):
    curve = bpy.data.curves.new(name, "CURVE")
    curve.dimensions = "3D"
    curve.resolution_u = 8
    curve.bevel_depth = radius
    curve.bevel_resolution = 3
    spline = curve.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for index, point in enumerate(points):
        loc = game_point(*point)
        spline.points[index].co = (loc.x, loc.y, loc.z, 1.0)
    spline.use_cyclic_u = cyclic
    obj = bpy.data.objects.new(name, curve)
    bpy.context.collection.objects.link(obj)
    assign(obj, mat)
    select_only(obj)
    bpy.ops.object.convert(target="MESH")
    mesh_obj = bpy.context.active_object
    mesh_obj.name = name
    shade_smooth(mesh_obj)
    assign(mesh_obj, mat)
    return mesh_obj


def basketball_seams(radius: float) -> list[list[tuple[float, float, float]]]:
    seams: list[list[tuple[float, float, float]]] = []
    steps = 72
    equator = []
    meridian = []
    for i in range(steps):
        angle = (i / steps) * math.tau
        equator.append((math.cos(angle) * radius, math.sin(angle) * radius, 0.0))
        meridian.append((math.cos(angle) * radius, 0.0, math.sin(angle) * radius))
    seams.extend((equator, meridian))
    for sign in (-1.0, 1.0):
        seam = []
        for i in range(steps):
            t = (i / steps) * math.tau
            seam.append(
                (
                    math.sin(t) * radius * 0.92,
                    sign * math.cos(t) * radius * 0.55,
                    math.cos(t * 2.0) * radius * 0.42,
                )
            )
        seams.append(seam)
    return seams


def build_ball() -> None:
    orange = material("BallLeather", (0.86, 0.34, 0.10), 0.46, 0.02)
    black = material("BallSeam", (0.08, 0.04, 0.03), 0.55, 0.0)
    add_uv_sphere("Ball", (0.0, 0.0, 0.0), BALL_RADIUS, orange, 64, 32)
    for index, seam in enumerate(basketball_seams(BALL_RADIUS * 1.012)):
        add_curve(f"BallSeam{index}", seam, 0.0065, black, cyclic=True)


def build_hoop() -> None:
    orange = material("Rim", (0.86, 0.27, 0.08), 0.28, 0.62)
    steel = material("RimSteel", (0.55, 0.58, 0.62), 0.32, 0.7)
    net = material("Net", (0.95, 0.94, 0.90), 0.72, 0.0, 0.92)
    add_torus("Rim", (0.0, HOOP_Y, 0.0), RIM_RADIUS, 0.016, orange, 64, 18, "y")
    add_box("RimBracket", (0.0, HOOP_Y + 0.01, 0.27), (0.16, 0.05, 0.18), steel)
    add_box("RimPlate", (0.0, HOOP_Y + 0.04, 0.36), (0.22, 0.12, 0.04), steel)
    for side in (-1.0, 1.0):
        add_cylinder(
            f"RimBolt{int(side)}",
            (side * 0.07, HOOP_Y + 0.04, 0.385),
            0.012,
            0.03,
            steel,
            12,
        ).rotation_euler = (math.radians(90.0), 0.0, 0.0)

    strand_count = 16
    net_bottom = HOOP_Y - 0.42
    for strand in range(strand_count):
        angle = (strand / strand_count) * math.tau
        points = []
        for step in range(9):
            t = step / 8
            wave = math.sin(t * math.pi) * 0.012
            radius = RIM_RADIUS - 0.02 - t * 0.09 + wave
            y = HOOP_Y - 0.01 - t * (HOOP_Y - 0.01 - net_bottom)
            twist = angle + t * 0.35
            points.append((math.cos(twist) * radius, y, math.sin(twist) * radius))
        add_curve(f"NetStrand{strand}", points, 0.006, net, cyclic=False)

    for ring, t in enumerate((0.28, 0.55, 0.82)):
        radius = RIM_RADIUS - 0.02 - t * 0.09
        y = HOOP_Y - 0.01 - t * (HOOP_Y - 0.01 - net_bottom)
        points = []
        for i in range(strand_count):
            angle = (i / strand_count) * math.tau + t * 0.35
            points.append((math.cos(angle) * radius, y, math.sin(angle) * radius))
        add_curve(f"NetRing{ring}", points, 0.0045, net, cyclic=True)


def build_backboard() -> None:
    glass = material("Backboard", (0.95, 0.94, 0.90), 0.18, 0.04, 0.92)
    frame = material("BackboardFrame", (0.72, 0.73, 0.75), 0.34, 0.55)
    target = material("Target", (0.82, 0.18, 0.10), 0.4, 0.05)
    pad = material("Padding", (0.12, 0.13, 0.16), 0.7, 0.0)
    steel = material("Pole", (0.45, 0.49, 0.54), 0.3, 0.72)
    add_box("Backboard", (0.0, 3.40, 0.42), (1.80, 1.05, 0.045), glass)
    add_box("BackboardFrameTop", (0.0, 3.94, 0.42), (1.86, 0.05, 0.06), frame)
    add_box("BackboardFrameBottom", (0.0, 2.86, 0.42), (1.86, 0.05, 0.06), frame)
    add_box("BackboardFrameLeft", (-0.925, 3.40, 0.42), (0.05, 1.13, 0.06), frame)
    add_box("BackboardFrameRight", (0.925, 3.40, 0.42), (0.05, 1.13, 0.06), frame)
    add_box("TargetTop", (0.0, 3.445, 0.445), (0.59, 0.035, 0.012), target)
    add_box("TargetBottom", (0.0, 3.005, 0.445), (0.59, 0.035, 0.012), target)
    add_box("TargetLeft", (-0.295, 3.225, 0.445), (0.035, 0.44, 0.012), target)
    add_box("TargetRight", (0.295, 3.225, 0.445), (0.035, 0.44, 0.012), target)
    add_box("BackboardPad", (0.0, 2.78, 0.42), (1.80, 0.10, 0.07), pad)
    add_cylinder("Pole", (0.0, 1.55, 0.92), 0.07, 3.10, steel, 24, 0.09)
    add_box("PoleBase", (0.0, 0.06, 0.92), (0.42, 0.12, 0.42), steel)
    add_box("SupportArm", (0.0, 3.18, 0.68), (0.10, 0.08, 0.52), steel)
    add_box("SupportBrace", (0.0, 2.72, 0.78), (0.06, 0.90, 0.06), steel)


def add_arc_line(name: str, radius: float, y: float, z_center: float, width: float, mat, start: float, end: float):
    points_outer = []
    points_inner = []
    steps = 48
    for i in range(steps + 1):
        t = start + (end - start) * (i / steps)
        x = math.cos(t) * radius
        z = z_center + math.sin(t) * radius
        points_outer.append((x, y, z))
    mesh = bpy.data.meshes.new(name)
    verts = []
    faces = []
    half = width * 0.5
    for i in range(steps + 1):
        t = start + (end - start) * (i / steps)
        ox = math.cos(t) * (radius + half)
        oz = z_center + math.sin(t) * (radius + half)
        ix = math.cos(t) * (radius - half)
        iz = z_center + math.sin(t) * (radius - half)
        verts.append(game_point(ox, y, oz))
        verts.append(game_point(ix, y, iz))
    for i in range(steps):
        a = i * 2
        faces.append((a, a + 1, a + 3, a + 2))
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    assign(obj, mat)
    return obj


def build_court() -> None:
    wood_a = material("WoodA", (0.74, 0.46, 0.24), 0.62, 0.03)
    wood_b = material("WoodB", (0.66, 0.39, 0.19), 0.64, 0.03)
    groove = material("WoodGroove", (0.42, 0.24, 0.12), 0.7, 0.02)
    paint = material("LanePaint", (0.62, 0.32, 0.16), 0.58, 0.02)
    line = material("CourtLine", (0.95, 0.90, 0.80), 0.48, 0.0)
    apron = material("Apron", (0.18, 0.14, 0.12), 0.8, 0.0)

    add_box("Apron", (0.0, -0.10, 7.4), (16.2, 0.12, 19.6), apron)
    plank_count = 28
    plank_width = 14.4 / plank_count
    for index in range(plank_count):
        x = -7.2 + plank_width * (index + 0.5)
        mat = wood_a if index % 2 == 0 else wood_b
        add_box(f"Plank{index}", (x, -0.02, 7.4), (plank_width - 0.012, 0.08, 18.2), mat)
        if index < plank_count - 1:
            seam_x = -7.2 + plank_width * (index + 1)
            add_box(f"Seam{index}", (seam_x, 0.018, 7.4), (0.012, 0.006, 18.2), groove)

    add_box("Lane", (0.0, 0.028, 10.4), (4.9, 0.012, 6.0), paint)
    add_box("FreeThrowLine", (0.0, 0.036, 0.10), (3.6, 0.008, 0.08), line)
    add_box("LaneLeft", (-2.45, 0.036, 10.4), (0.08, 0.008, 6.0), line)
    add_box("LaneRight", (2.45, 0.036, 10.4), (0.08, 0.008, 6.0), line)
    add_box("Baseline", (0.0, 0.036, 13.4), (4.98, 0.008, 0.08), line)
    add_box("SidelineLeft", (-7.15, 0.036, 7.4), (0.08, 0.008, 18.0), line)
    add_box("SidelineRight", (7.15, 0.036, 7.4), (0.08, 0.008, 18.0), line)
    add_arc_line("ThreePointArc", 6.05, 0.036, 0.10, 0.08, line, math.pi, math.tau)
    add_torus("FreeThrowCircle", (0.0, 0.036, 0.10), 1.80, 0.035, line, 48, 10, "y")

    for side in (-1.0, 1.0):
        for mark in range(4):
            z = 8.2 + mark * 1.15
            add_box(f"LaneMark{int(side)}_{mark}", (side * 2.62, 0.036, z), (0.28, 0.008, 0.08), line)


def export_selected(path: str) -> None:
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=False,
        export_normals=True,
        export_materials="EXPORT",
        export_cameras=False,
        use_selection=False,
        export_animations=False,
    )


def export_model(builder, filename: str) -> None:
    clear_scene()
    builder()
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, filename)
    export_selected(path)
    print(f"exported {path}")


def main() -> None:
    export_model(build_ball, "ball.glb")
    export_model(build_hoop, "hoop.glb")
    export_model(build_backboard, "backboard.glb")
    export_model(build_court, "court.glb")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"Blender model build failed: {error}", file=sys.stderr)
        raise
