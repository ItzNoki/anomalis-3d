import bpy
import bmesh
import math
import random
from mathutils import Vector, Matrix, Euler

def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)

def ensure_collection(name, parent=None):
    if name in bpy.data.collections:
        return bpy.data.collections[name]
    col = bpy.data.collections.new(name)
    if parent is None:
        bpy.context.scene.collection.children.link(col)
    else:
        parent.children.link(col)
    return col

def link_obj(obj, col):
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)

def create_materials():
    mats = {}

    # 1. Matériau Écailles de Pangolin (kératine brun doré + stries procédurales)
    mat_scale = bpy.data.materials.new("Pangolin_Scale_Mat")
    mat_scale.use_nodes = True
    nt = mat_scale.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.42
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.25

    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.inputs["Scale"].default_value = (12.0, 12.0, 28.0)

    wave = nt.nodes.new("ShaderNodeTexWave")
    wave.wave_type = 'BANDS'
    wave.bands_direction = 'X'
    wave.inputs["Scale"].default_value = 4.0
    wave.inputs["Distortion"].default_value = 3.5
    wave.inputs["Detail"].default_value = 5.0

    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.2
    ramp.color_ramp.elements[0].color = (0.14, 0.08, 0.03, 1.0)
    ramp.color_ramp.elements[1].position = 0.8
    ramp.color_ramp.elements[1].color = (0.48, 0.30, 0.13, 1.0)

    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.35
    bump.inputs["Distance"].default_value = 0.02

    nt.links.new(tex_coord.outputs["Object"], mapping.inputs["Vector"])
    nt.links.new(mapping.outputs["Vector"], wave.inputs["Vector"])
    nt.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(wave.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    mats["scale"] = mat_scale

    # 2. Matériau Corps / Peau sombre du pangolin
    mat_body = bpy.data.materials.new("Pangolin_Body_Mat")
    mat_body.use_nodes = True
    bsdf_b = mat_body.node_tree.nodes.get("Principled BSDF")
    bsdf_b.inputs["Base Color"].default_value = (0.09, 0.06, 0.04, 1.0)
    bsdf_b.inputs["Roughness"].default_value = 0.78
    mats["body"] = mat_body

    # 3. Matériau Griffes (orange-brun kératine)
    mat_claw = bpy.data.materials.new("Pangolin_Claw_Mat")
    mat_claw.use_nodes = True
    bsdf_c = mat_claw.node_tree.nodes.get("Principled BSDF")
    bsdf_c.inputs["Base Color"].default_value = (0.42, 0.15, 0.05, 1.0)
    bsdf_c.inputs["Roughness"].default_value = 0.35
    mats["claw"] = mat_claw

    # 4. Matériau Visage / Peau humaine avec taches de terre
    mat_face = bpy.data.materials.new("Human_Face_Dirt_Mat")
    mat_face.use_nodes = True
    nt_f = mat_face.node_tree
    nt_f.nodes.clear()

    out_f = nt_f.nodes.new("ShaderNodeOutputMaterial")
    bsdf_f = nt_f.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf_f.inputs["Roughness"].default_value = 0.58
    if "Subsurface Weight" in bsdf_f.inputs:
        bsdf_f.inputs["Subsurface Weight"].default_value = 0.25

    tc_f = nt_f.nodes.new("ShaderNodeTexCoord")
    noise_dirt = nt_f.nodes.new("ShaderNodeTexNoise")
    noise_dirt.inputs["Scale"].default_value = 9.5
    noise_dirt.inputs["Detail"].default_value = 8.0
    noise_dirt.inputs["Roughness"].default_value = 0.65

    ramp_dirt = nt_f.nodes.new("ShaderNodeValToRGB")
    ramp_dirt.color_ramp.elements[0].position = 0.58
    ramp_dirt.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
    ramp_dirt.color_ramp.elements[1].position = 0.76
    ramp_dirt.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)

    mix_col = nt_f.nodes.new("ShaderNodeMix")
    mix_col.data_type = 'RGBA'
    mix_col.inputs["A"].default_value = (0.68, 0.47, 0.36, 1.0)  # Peau
    mix_col.inputs["B"].default_value = (0.24, 0.11, 0.04, 1.0)  # Terre ocre

    bump_f = nt_f.nodes.new("ShaderNodeBump")
    bump_f.inputs["Strength"].default_value = 0.22
    bump_f.inputs["Distance"].default_value = 0.015

    nt_f.links.new(tc_f.outputs["Object"], noise_dirt.inputs["Vector"])
    nt_f.links.new(noise_dirt.outputs["Fac"], ramp_dirt.inputs["Fac"])
    nt_f.links.new(ramp_dirt.outputs["Color"], mix_col.inputs["Factor"])
    nt_f.links.new(mix_col.outputs["Result"], bsdf_f.inputs["Base Color"])
    nt_f.links.new(ramp_dirt.outputs["Color"], bump_f.inputs["Height"])
    nt_f.links.new(bump_f.outputs["Normal"], bsdf_f.inputs["Normal"])
    nt_f.links.new(bsdf_f.outputs["BSDF"], out_f.inputs["Surface"])
    mats["face"] = mat_face

    # 5. Matériau Langue rose
    mat_tongue = bpy.data.materials.new("Tongue_Mat")
    mat_tongue.use_nodes = True
    bsdf_t = mat_tongue.node_tree.nodes.get("Principled BSDF")
    bsdf_t.inputs["Base Color"].default_value = (0.78, 0.36, 0.34, 1.0)
    bsdf_t.inputs["Roughness"].default_value = 0.25
    if "Subsurface Weight" in bsdf_t.inputs:
        bsdf_t.inputs["Subsurface Weight"].default_value = 0.4
    mats["tongue"] = mat_tongue

    # 6. Matériau Terre ocre granuleuse
    mat_dirt = bpy.data.materials.new("Ochre_Dirt_Mat")
    mat_dirt.use_nodes = True
    nt_d = mat_dirt.node_tree
    nt_d.nodes.clear()

    out_d = nt_d.nodes.new("ShaderNodeOutputMaterial")
    bsdf_d = nt_d.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf_d.inputs["Roughness"].default_value = 0.9

    tc_d = nt_d.nodes.new("ShaderNodeTexCoord")
    noise_d = nt_d.nodes.new("ShaderNodeTexNoise")
    noise_d.inputs["Scale"].default_value = 18.0
    noise_d.inputs["Detail"].default_value = 10.0
    noise_d.inputs["Roughness"].default_value = 0.7

    ramp_d = nt_d.nodes.new("ShaderNodeValToRGB")
    ramp_d.color_ramp.elements[0].position = 0.25
    ramp_d.color_ramp.elements[0].color = (0.28, 0.11, 0.03, 1.0)
    ramp_d.color_ramp.elements[1].position = 0.8
    ramp_d.color_ramp.elements[1].color = (0.68, 0.27, 0.07, 1.0)

    bump_d = nt_d.nodes.new("ShaderNodeBump")
    bump_d.inputs["Strength"].default_value = 0.75
    bump_d.inputs["Distance"].default_value = 0.05

    nt_d.links.new(tc_d.outputs["Object"], noise_d.inputs["Vector"])
    nt_d.links.new(noise_d.outputs["Fac"], ramp_d.inputs["Fac"])
    nt_d.links.new(ramp_d.outputs["Color"], bsdf_d.inputs["Base Color"])
    nt_d.links.new(noise_d.outputs["Fac"], bump_d.inputs["Height"])
    nt_d.links.new(bump_d.outputs["Normal"], bsdf_d.inputs["Normal"])
    nt_d.links.new(bsdf_d.outputs["BSDF"], out_d.inputs["Surface"])
    mats["dirt"] = mat_dirt

    return mats

def create_pangolin_body(col, mats):
    # Corps courbé vers l'avant/bas
    bpy.ops.mesh.primitive_uv_sphere_add(segments=36, ring_count=24, radius=1.0, location=(0.45, 0.15, 0.45))
    body = bpy.context.active_object
    body.name = "Pangolin_Body"
    body.scale = (1.35, 0.95, 1.05)
    body.rotation_euler = (0.15, -0.35, -0.25)
    bpy.ops.object.transform_apply(location=False, rotation=True, scale=True)
    body.data.materials.append(mats["body"])
    link_obj(body, col)

    # Génération d'écailles superposées sur le dos et les flancs
    bm = bmesh.new()
    # Forme d'une écaille en tuile arrondie
    cols_u, rows_v = 6, 6
    grid = []
    for v in range(rows_v):
        row = []
        tv = v / (rows_v - 1)
        width = 0.26 * (1.0 - 0.55 * (tv ** 1.4))
        length = 0.34
        z_arch = 0.04 * math.sin(tv * math.pi)
        for u in range(cols_u):
            tu = (u / (cols_u - 1)) * 2.0 - 1.0
            x = tu * width
            y = tv * length
            z = z_arch - 0.03 * (tu ** 2)
            row.append(bm.verts.new((x, y, z)))
        grid.append(row)

    for v in range(rows_v - 1):
        for u in range(cols_u - 1):
            bm.faces.new((grid[v][u], grid[v][u+1], grid[v+1][u+1], grid[v+1][u]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    scale_mesh = bpy.data.meshes.new("Pangolin_Scale_Mesh")
    bm.to_mesh(scale_mesh)
    bm.free()
    scale_mesh.materials.append(mats["scale"])

    # Placement des écailles sur le corps
    rng = random.Random(42)
    body_verts = body.data.vertices
    placed = 0
    for idx, v in enumerate(body_verts):
        if idx % 3 != 0:
            continue
        pos = body.matrix_world @ v.co
        normal = (body.matrix_world.to_3x3() @ v.normal).normalized()
        # Ignorer le dessous très bas
        if normal.z < -0.45:
            continue
        scale_obj = bpy.data.objects.new(f"Scale_{placed:03d}", scale_mesh)
        scale_obj.location = pos + normal * 0.02
        rot_quat = normal.to_track_quat('Z', 'Y')
        scale_obj.rotation_euler = rot_quat.to_euler()
        # Inclinaison vers l'arrière/haut comme de vraies écailles
        scale_obj.rotate_axis('X', math.radians(-38.0 + rng.uniform(-8, 8)))
        scale_obj.rotate_axis('Z', rng.uniform(-12, 12) * math.pi / 180.0)
        s_factor = rng.uniform(0.75, 1.25)
        scale_obj.scale = (s_factor, s_factor, s_factor)
        link_obj(scale_obj, col)
        placed += 1

    # Griffes courbées à l'avant du corps
    claw_positions = [
        ((0.05, -0.35, -0.25), (0.2, -0.4, 0.3)),
        ((-0.08, -0.28, -0.35), (0.1, -0.3, 0.2)),
        ((-0.22, -0.20, -0.40), (-0.1, -0.2, 0.1)),
    ]
    for i, (loc, rot) in enumerate(claw_positions):
        bm_c = bmesh.new()
        segs = 10
        rings = 10
        c_rings = []
        for s in range(segs + 1):
            t = s / segs
            rad = 0.09 * ((1.0 - t) ** 1.35) + 0.004
            cx = t * 0.36
            cz = -0.18 * (t ** 1.7)
            ring = []
            for r in range(rings):
                ang = 2.0 * math.pi * r / rings
                vx = cx + math.cos(ang) * rad * 0.6
                vy = math.sin(ang) * rad
                vz = cz + math.cos(ang) * rad * 0.6
                ring.append(bm_c.verts.new((vx, vy, vz)))
            c_rings.append(ring)
        for s in range(segs):
            for r in range(rings):
                rn = (r + 1) % rings
                bm_c.faces.new((c_rings[s][r], c_rings[s][rn], c_rings[s+1][rn], c_rings[s+1][r]))
        bmesh.ops.recalc_face_normals(bm_c, faces=bm_c.faces)
        c_mesh = bpy.data.meshes.new(f"Claw_Mesh_{i}")
        bm_c.to_mesh(c_mesh)
        bm_c.free()
        c_mesh.materials.append(mats["claw"])

        claw_obj = bpy.data.objects.new(f"Pangolin_Claw_{i}", c_mesh)
        claw_obj.location = loc
        claw_obj.rotation_euler = rot
        link_obj(claw_obj, col)

def create_face_and_tongue(col, mats):
    # Visage stylisé orienté vers la caméra (-Y)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=24, radius=0.52)

    for v in bm.verts:
        x, y, z = v.co.x, v.co.y, v.co.z
        # Allongement vertical léger et effilement vers le menton
        chin_taper = 1.0 - 0.24 * max(0.0, -z / 0.52)
        x *= 0.88 * chin_taper
        z *= 1.18
        y *= 0.92

        # Pommettes et front
        if z > 0.05 and y < 0.0:
            cheek = math.exp(-((z - 0.08) ** 2) / 0.04) * math.exp(-(x ** 2) / 0.08)
            y -= 0.045 * cheek

        # Nez proéminent vers l'avant (-Y)
        nose_dist = math.sqrt((x / 0.075) ** 2 + ((z - 0.04) / 0.11) ** 2)
        if nose_dist < 1.0 and y < 0.0:
            nose_bump = (1.0 - nose_dist ** 2) * 0.16
            y -= nose_bump

        # Orbites oculaires légèrement creusées
        for eye_x in (-0.17, 0.17):
            eye_d = math.sqrt(((x - eye_x) / 0.085) ** 2 + ((z - 0.14) / 0.055) ** 2)
            if eye_d < 1.0 and y < 0.0:
                y += (1.0 - eye_d ** 2) * 0.035

        # Bouche / lèvre inférieure
        mouth_d = math.sqrt((x / 0.13) ** 2 + ((z + 0.18) / 0.04) ** 2)
        if mouth_d < 1.0 and y < 0.0:
            y -= (1.0 - mouth_d ** 2) * 0.025

        v.co = Vector((x, y, z))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    face_mesh = bpy.data.meshes.new("Human_Face_Mesh")
    bm.to_mesh(face_mesh)
    bm.free()
    face_mesh.materials.append(mats["face"])

    face_obj = bpy.data.objects.new("Catalin_Face", face_mesh)
    face_obj.location = (-0.38, -0.35, 0.12)
    face_obj.rotation_euler = (0.08, 0.0, 0.12)
    link_obj(face_obj, col)

    # Longue langue rose sortant sous le menton et courbée vers l'avant/bas
    bm_t = bmesh.new()
    segs = 18
    rings = 12
    t_rings = []
    for s in range(segs + 1):
        t = s / segs
        rad = 0.068 * (1.0 - 0.55 * (t ** 1.2))
        ty = -t * 0.42
        tz = -0.14 * t - 0.16 * (t ** 2.2)
        tx = 0.02 * math.sin(t * math.pi * 1.5)
        ring = []
        for r in range(rings):
            ang = 2.0 * math.pi * r / rings
            vx = tx + math.cos(ang) * rad
            vy = ty + math.sin(ang) * rad * 0.75
            vz = tz + math.sin(ang) * rad
            ring.append(bm_t.verts.new((vx, vy, vz)))
        t_rings.append(ring)

    for s in range(segs):
        for r in range(rings):
            rn = (r + 1) % rings
            bm_t.faces.new((t_rings[s][r], t_rings[s][rn], t_rings[s+1][rn], t_rings[s+1][r]))

    bmesh.ops.recalc_face_normals(bm_t, faces=bm_t.faces)
    tongue_mesh = bpy.data.meshes.new("Pangolin_Tongue_Mesh")
    bm_t.to_mesh(tongue_mesh)
    bm_t.free()
    tongue_mesh.materials.append(mats["tongue"])

    tongue_obj = bpy.data.objects.new("Catalin_Tongue", tongue_mesh)
    tongue_obj.location = (-0.38, -0.36, -0.30)
    link_obj(tongue_obj, col)

def create_terrain_and_lighting(col, mats):
    # Butte de terre ocre au premier plan / sous le personnage
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=64, y_segments=64, size=3.5)
    rng = random.Random(108)
    for v in bm.verts:
        x, y = v.co.x, v.co.y
        # Remonte vers le premier plan (-Y) et sur la droite (+X)
        mound = 0.45 * math.exp(-((y + 0.8) ** 2) / 1.4) + 0.25 * math.exp(-((x - 0.8) ** 2) / 1.8)
        grain = 0.045 * math.sin(x * 7.0) * math.cos(y * 7.0) + rng.uniform(-0.025, 0.025)
        v.co.z = -0.65 + mound + grain

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    terrain_mesh = bpy.data.meshes.new("Ochre_Mound_Mesh")
    bm.to_mesh(terrain_mesh)
    bm.free()
    terrain_mesh.materials.append(mats["dirt"])

    terrain_obj = bpy.data.objects.new("Ochre_Dirt_Mound", terrain_mesh)
    link_obj(terrain_obj, col)

    # Ciel bleu doux via World shader
    world = bpy.data.worlds.new("Sky_World")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (0.42, 0.66, 0.88, 1.0)
    bg.inputs["Strength"].default_value = 1.1
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    # Lumière soleil latérale douce
    sun_data = bpy.data.lights.new("Sun_Key", type='SUN')
    sun_data.energy = 3.2
    sun_data.color = (1.0, 0.94, 0.84)
    sun_data.angle = math.radians(4.0)
    sun_obj = bpy.data.objects.new("Sun_Key", sun_data)
    sun_obj.location = (-3.0, -3.0, 4.0)
    sun_obj.rotation_euler = (math.radians(52.0), math.radians(15.0), math.radians(-35.0))
    link_obj(sun_obj, col)

    # Caméra cadrée sur le personnage
    cam_data = bpy.data.cameras.new("Main_Camera")
    cam_data.lens = 45.0
    cam_obj = bpy.data.objects.new("Main_Camera", cam_data)
    cam_obj.location = (-0.15, -3.3, 0.15)
    direction = Vector((-0.05, 0.0, 0.05)) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
    link_obj(cam_obj, col)
    bpy.context.scene.camera = cam_obj

    # Moteur de rendu Cycles si disponible, sinon Eevee
    scene = bpy.context.scene
    try:
        scene.render.engine = 'CYCLES'
        scene.cycles.samples = 64
    except Exception:
        pass

def main():
    clear_scene()
    col = ensure_collection("Catalin_Pangolin_3D")
    mats = create_materials()
    create_pangolin_body(col, mats)
    create_face_and_tongue(col, mats)
    create_terrain_and_lighting(col, mats)
    prepare_for_web_export(col)

if __name__ == "__main__":
    main()
def prepare_for_web_export(col):
    root = bpy.data.objects.new("Catalino_Pangolino_Root", None)
    col.objects.link(root)
    for obj in list(col.objects):
        if obj.type == 'MESH' and "Mound" not in obj.name and "Terrain" not in obj.name:
            obj.parent = root
    return root
