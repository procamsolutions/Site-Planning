import * as THREE from './three-lite';
import type { CameraKind } from '../model/floors';

const BODY = 0xf2efea;
const DARK = 0x393732;
const LENS = 0xffb547;
const RAD = Math.PI / 180;

/**
 * A ceiling or wall camera of the given type, facing +x, drawn larger than life for legibility.
 * The origin sits 0.3 m below the mounting height; the mount plate is at +0.38.
 */
export function buildCameraModel(kind: CameraKind): THREE.Group {
  const group = new THREE.Group();
  const body = new THREE.MeshStandardMaterial({ color: BODY, roughness: 0.35, metalness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: DARK, roughness: 0.5 });
  const lens = new THREE.MeshBasicMaterial({ color: LENS });

  const part = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Group = group) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
  const cyl = (top: number, bottom: number, height: number) => new THREE.CylinderGeometry(top, bottom, height, 24);
  const ball = (r: number) => new THREE.SphereGeometry(r, 20, 14);
  const arm = () => {
    part(cyl(0.05, 0.05, 0.36), dark, 0, 0.2);
    part(cyl(0.16, 0.16, 0.06), dark, 0, 0.38);
  };

  if (kind === 'bullet') {
    arm();
    const head = new THREE.Group();
    part(cyl(0.17, 0.2, 0.62), body, 0.2, 0, 0, head).rotation.z = Math.PI / 2;
    part(new THREE.BoxGeometry(0.7, 0.05, 0.44), body, 0.22, 0.2, 0, head);
    part(cyl(0.11, 0.11, 0.06), lens, 0.53, 0, 0, head).rotation.z = Math.PI / 2;
    head.rotation.z = -16 * RAD;
    group.add(head);
  } else if (kind === 'turret') {
    part(cyl(0.3, 0.34, 0.16), body, 0, 0.3);
    part(ball(0.27), body, 0, 0.1);
    part(cyl(0.13, 0.15, 0.14), dark, 0.2, 0.02).rotation.z = Math.PI / 2 - 25 * RAD;
    part(ball(0.08), lens, 0.28, -0.02);
  } else if (kind === 'dome') {
    part(cyl(0.42, 0.42, 0.14), body, 0, 0.31);
    part(ball(0.29), dark, 0, 0.18);
    part(ball(0.1), lens, 0.24, 0.08);
  } else if (kind === 'fisheye') {
    part(cyl(0.46, 0.46, 0.18), body, 0, 0.29);
    part(ball(0.18), lens, 0, 0.2);
  } else if (kind === 'ptz') {
    part(cyl(0.07, 0.07, 0.3), body, 0, 0.5);
    part(cyl(0.3, 0.36, 0.3), body, 0, 0.26);
    part(ball(0.33), body, 0, 0);
    part(cyl(0.17, 0.17, 0.2), dark, 0.27, -0.04).rotation.z = Math.PI / 2;
    part(cyl(0.11, 0.11, 0.05), lens, 0.39, -0.04).rotation.z = Math.PI / 2;
  } else {
    // Panoramic: a wide bar with a row of lenses fanned across 180°.
    part(cyl(0.5, 0.5, 0.26), body, 0, 0.2);
    for (const deg of [-66, -22, 22, 66]) {
      part(ball(0.12), lens, Math.cos(deg * RAD) * 0.47, 0.18, Math.sin(deg * RAD) * 0.47);
    }
  }
  return group;
}
