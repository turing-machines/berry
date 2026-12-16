import {crc32, deflateSync} from 'node:zlib'

// Authored tetrahedra make geometry, transforms and pixels observable without
// depending on a vendor sample, remote material or proprietary CAD project.
const points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]]
const faces = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]]
const obj = points.map(p => 'v ' + p.join(' ')).join('\n') + '\n' + faces.map(f => 'f ' + f.map(i => i + 1).join(' ')).join('\n')
const stl = 'solid tetra\n' + faces.map(f => 'facet normal 0 0 0\nouter loop\n' + f.map(i => 'vertex ' + points[i]!.join(' ')).join('\n') + '\nendloop\nendfacet').join('\n') + '\nendsolid tetra'
const plyHeader = 'ply\nformat ascii 1.0\nelement vertex 4\nproperty float x\nproperty float y\nproperty float z\nelement face 4\nproperty list uchar int vertex_indices\nend_header\n'
const ply = plyHeader + points.map(p => p.join(' ')).join('\n') + '\n' + faces.map(f => '3 ' + f.join(' ')).join('\n')
const vertices = Buffer.from(new Float32Array(points.flat()).buffer)
const binary = Buffer.concat([vertices, Buffer.from(new Uint16Array(faces.flat()).buffer)])
const data = (bytes: Buffer, mediaType = 'application/octet-stream') => 'data:' + mediaType + ';base64,' + bytes.toString('base64')
const gltf = {asset: {version: '2.0'}, scene: 0, scenes: [{nodes: [0]}], nodes: [{mesh: 0}],
  meshes: [{primitives: [{attributes: {POSITION: 0}, indices: 1}]}], buffers: [{byteLength: binary.length, uri: data(binary)}],
  bufferViews: [{buffer: 0, byteOffset: 0, byteLength: 48}, {buffer: 0, byteOffset: 48, byteLength: 24}],
  accessors: [{bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1]},
    {bufferView: 1, componentType: 5123, count: 12, type: 'SCALAR'}]}
const json = (value: unknown) => Buffer.from(JSON.stringify(value))
const glbModel = {...gltf, buffers: [{byteLength: binary.length}]}, jsonBytes = json(glbModel)
const padded = Buffer.alloc(Math.ceil(jsonBytes.length / 4) * 4, 32)
jsonBytes.copy(padded)
const header = Buffer.alloc(12), jsonHeader = Buffer.alloc(8), binaryHeader = Buffer.alloc(8)
header.writeUInt32LE(0x46546c67, 0)
header.writeUInt32LE(2, 4)
header.writeUInt32LE(28 + padded.length + binary.length, 8)
jsonHeader.writeUInt32LE(padded.length, 0)
jsonHeader.writeUInt32LE(0x4e4f534a, 4)
binaryHeader.writeUInt32LE(binary.length, 0)
binaryHeader.writeUInt32LE(0x004e4942, 4)
const binarySTL = Buffer.alloc(84 + faces.length * 50)
binarySTL.write('solid binary tetrahedron')
binarySTL.writeUInt32LE(faces.length, 80)
faces.forEach((face, i) => face.flatMap(v => points[v]!).forEach((value, j) => binarySTL.writeFloatLE(value, 84 + i * 50 + 12 + j * 4)))
const binaryFaces = Buffer.alloc(faces.length * 13)
faces.forEach((face, i) => {binaryFaces[i * 13] = 3
  face.forEach((value, j) => binaryFaces.writeInt32LE(value, i * 13 + 1 + j * 4))})
const chunk = (type: string, bytes: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), bytes]), size = Buffer.alloc(4), checksum = Buffer.alloc(4)
  size.writeUInt32BE(bytes.length)
  checksum.writeUInt32BE(crc32(body))
  return Buffer.concat([size, body, checksum])
}
const pngHeader = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])
const red = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', pngHeader),
  chunk('IDAT', deflateSync(Buffer.from([0, 255, 0, 0]))), chunk('IEND', Buffer.alloc(0))])
const textured = {...gltf, meshes: [{primitives: [{attributes: {POSITION: 0, TEXCOORD_0: 2}, indices: 1, material: 0}]}],
  buffers: [...gltf.buffers, {byteLength: 32, uri: data(Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]).buffer))}],
  bufferViews: [...gltf.bufferViews, {buffer: 1, byteOffset: 0, byteLength: 32}],
  accessors: [...gltf.accessors, {bufferView: 2, componentType: 5126, count: 4, type: 'VEC2'}],
  images: [{uri: data(red, 'image/png')}], textures: [{source: 0}],
  materials: [{pbrMetallicRoughness: {baseColorTexture: {index: 0}, metallicFactor: 0, roughnessFactor: 1}}]}
const instances = {...gltf, scenes: [{nodes: [0, 1]}], nodes: [{mesh: 0, translation: [-2, 0, 0]}, {mesh: 0, translation: [2, 0, 0]}]}

export const modelPreviews: Record<string, {bytes: Buffer; triangles: number; meshes: number; browser?: true}> = {
  'tetra.obj': {bytes: Buffer.from(obj), triangles: 4, meshes: 1},
  'tetra.stl': {bytes: Buffer.from(stl), triangles: 4, meshes: 1},
  'binary.stl': {bytes: binarySTL, triangles: 4, meshes: 1},
  'tetra.ply': {bytes: Buffer.from(ply), triangles: 4, meshes: 1},
  'binary.ply': {bytes: Buffer.concat([Buffer.from(plyHeader.replace('ascii', 'binary_little_endian')), vertices, binaryFaces]), triangles: 4, meshes: 1},
  'tetra.off': {bytes: Buffer.from('OFF\n4 4 0\n' + points.map(p => p.join(' ')).join('\n') + '\n' + faces.map(f => '3 ' + f.join(' ')).join('\n')), triangles: 4, meshes: 1},
  'tetra.gltf': {bytes: json(gltf), triangles: 4, meshes: 1},
  'tetra.glb': {bytes: Buffer.concat([header, jsonHeader, padded, binaryHeader, binary]), triangles: 4, meshes: 1},
  'tetra.wrl': {bytes: Buffer.from('#VRML V2.0 utf8\nShape { geometry IndexedFaceSet { coord Coordinate { point [' + points.map(p => p.join(' ')).join(',') + '] } coordIndex [' + faces.map(f => f.join(',') + ',-1').join(',') + '] } }'), triangles: 4, meshes: 1, browser: true},
  'instances.gltf': {bytes: json(instances), triangles: 8, meshes: 1},
  'textured.gltf': {bytes: json(textured), triangles: 4, meshes: 1, browser: true},
  'missing-material.obj': {bytes: Buffer.from('mtllib absent.mtl\n' + obj), triangles: 4, meshes: 1},
}

export const refusedModelPreviews: Record<string, Buffer> = {
  ...Object.fromEntries(['obj', 'stl', 'ply', 'off', 'gltf', 'glb', 'wrl'].map(extension => ['broken.' + extension, Buffer.from('This is not a model.')])),
  'empty.obj': Buffer.from('v 0 0 0\nv 1 1 1'),
  'nonfinite.obj': Buffer.from(obj.replace('v 1 0 0', 'v Infinity 0 0')),
  'float-overflow.obj': Buffer.from(obj.replace('v 1 0 0', 'v 1e100 0 0')),
  'nonfinite-uv.obj': Buffer.from(obj.split('\nf ')[0] + '\nvt Infinity 0\nf 1/1 2/1 3/1'),
  'remote.gltf': json({...gltf, buffers: [{byteLength: binary.length, uri: 'https://invalid.example/model.bin'}]}),
  'related.gltf': json({...gltf, buffers: [{byteLength: binary.length, uri: 'folder/model.bin'}]}),
  'many-instances.gltf': json({...gltf, scenes: [{nodes: Array.from({length: 4097}, (_, i) => i)}], nodes: Array.from({length: 4097}, () => ({mesh: 0}))}),
  'broken-texture.gltf': json({...textured, images: [{uri: data(Buffer.from('Not a PNG'), 'image/png')}]}),
}
