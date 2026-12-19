// The supplied GLBs animate vertex positions with morph targets. Their sampled
// world-space meshes keep the part boundaries used for picking the molecules.
const COLORS = {
    A: [1.00, 0.39, 0.035],
    G: [0.96, 0.045, 0.035],
    C: [1.00, 0.79, 0.11],
    T: [0.58, 0.88, 0.12],
    U: [0.88, 0.035, 0.85],
    backbone: [0.20, 0.78, 0.87],
    bond: [0.99, 0.97, 0.92]
};
const DEPTH_BINS = 4096;
const HIDDEN_FACE = 0xffff;
// Fitted to the standalone DNA and RNA renders in the source PSD.
const CAMERA_DISTANCE = 24.74;
const PIXELS_PER_UNIT = 122.54;

export function readModel(buffer) {
    const headerBytes = new DataView(buffer).getUint32(0, true);
    const json = new TextDecoder().decode(new Uint8Array(buffer, 4, headerBytes)).trim();
    const header = JSON.parse(json);
    const indicesOffset = 4 + ((headerBytes + 3) & ~3);
    const faces = new Uint32Array(buffer, indicesOffset, header.indexCount);
    const poses = new Int16Array(buffer, indicesOffset + faces.byteLength);
    if (poses.length !== header.vertices * header.frames * 3)
        throw new Error("Molekülün poz verisi eksik.");
    return { ...header, faces, poses };
}

export class Molecule {
    constructor(data, renderer, isRNA) {
        this.isRNA = isRNA;
        this.data = data;
        const count = data.vertices;
        this.mesh = renderer.createMeshData(count, data.indexCount, {debugLabel: "Molekül"});
        this.mesh.texCoords.fill(0);
        this.mesh.markAllVertexDataChanged(0, count);
        this.local = new Float32Array(count * 3);
        this.normal = new Float32Array(count * 3);
        this.depth = new Float32Array(count);
        this.bins = new Uint16Array(data.indexCount / 3);
        this.offsets = new Uint32Array(DEPTH_BINS);
        this.partForVertex = new Uint16Array(count);
        data.parts.forEach((part, index) => {
            this.partForVertex.fill(index, part.start, part.start + part.count);
        });
        this.pose = -1;
        this.projectionVersion = 0;
        this.selected = null;
        this.dirty = true;
    }

    setPose(fraction) {
        if (this.pose === fraction) return;
        this.pose = fraction;
        const {poses, faces, frames, unit} = this.data;
        const position = fraction * (frames - 1);
        const first = Math.floor(position);
        const weight = position - first;
        const a = first * this.local.length;
        const b = Math.min(frames - 1, first + 1) * this.local.length;
        for (let i = 0; i < this.local.length; i++)
            this.local[i] = unit * (poses[a+i] + (poses[b+i] - poses[a+i]) * weight);

        // The RNA mesh starts at U from the top, while its matching diagram
        // starts at A. Rotate the strand end-for-end around its centre.
        // Rotating both axes preserves face winding and the helix handedness.
        if (this.isRNA) {
            for (let i = 0; i < this.local.length; i += 3) {
                this.local[i+1] = 11 - this.local[i+1];
                this.local[i+2] = -this.local[i+2];
            }
        }

        // Recalculate area-weighted normals from the deformed surface, including
        // the twist along each blue segment. Camera motion reuses these normals.
        const n = this.normal, p = this.local;
        n.fill(0);
        for (let i = 0; i < faces.length; i += 3) {
            const u = 3*faces[i], v = 3*faces[i+1], w = 3*faces[i+2];
            const ax=p[v]-p[u], ay=p[v+1]-p[u+1], az=p[v+2]-p[u+2];
            const bx=p[w]-p[u], by=p[w+1]-p[u+1], bz=p[w+2]-p[u+2];
            const nx=ay*bz-az*by, ny=az*bx-ax*bz, nz=ax*by-ay*bx;
            n[u]+=nx; n[u+1]+=ny; n[u+2]+=nz;
            n[v]+=nx; n[v+1]+=ny; n[v+2]+=nz;
            n[w]+=nx; n[w+1]+=ny; n[w+2]+=nz;
        }
        for (let i = 0; i < n.length; i += 3) {
            const length = Math.hypot(n[i], n[i+1], n[i+2]) || 1;
            n[i] /= length; n[i+1] /= length; n[i+2] /= length;
        }
        this.dirty = true;
    }

    prepare(view) {
        const {yaw, pitch, zoom, x, y} = view;
        const sy=Math.sin(yaw), cy=Math.cos(yaw), sx=Math.sin(pitch), cx=Math.cos(pitch);
        const scale = PIXELS_PER_UNIT * zoom;
        const vertex = this.mesh.positions, color = this.mesh.colors;
        const p = this.local, n = this.normal;
        let nearest = -Infinity, farthest = Infinity;
        for (const part of this.data.parts) {
            const rgb = COLORS[part.kind] || COLORS[part.base];
            const selected = this.selected;
            const highlight = selected && part.owner === selected.owner &&
                (part.kind === 'base' || selected.kind === 'backbone' && part.kind === 'backbone');
            const tint = highlight ? 0.24 : 0;
            for (let i = part.start; i < part.start + part.count; i++) {
                const j = i*3, k = i*4;
                const px = p[j], py = p[j+1] - 5.5, pz = p[j+2];
                const yawZ = -sy*px + cy*pz;
                const z = sx*py + cx*yawZ;
                const perspective = CAMERA_DISTANCE / (CAMERA_DISTANCE - z);
                vertex[j]   = x + scale*perspective*(cy*px + sy*pz);
                vertex[j+1] = y - scale*perspective*(cx*py - sx*yawZ);
                // Store a scaled reciprocal camera distance. With the layer
                // projected orthographically this interpolates linearly across
                // a face. Hidden ends of bonds now fail the GPU depth test.
                vertex[j+2] = 500 + 1200 * (perspective - 1);
                this.depth[i] = z;
                if (z < farthest) farthest = z;
                if (z > nearest) nearest = z;
                const nz = -sy*n[j] + cy*n[j+2];
                const light = -0.36*(cy*n[j]+sy*n[j+2]) +
                    0.48*(cx*n[j+1]-sx*nz) + 0.80*(sx*n[j+1]+cx*nz);
                const shade = 0.68 + 0.32*Math.max(0,light);
                color[k] = rgb[0]*shade*(1-tint)+tint;
                color[k+1] = rgb[1]*shade*(1-tint)+tint;
                color[k+2] = rgb[2]*shade*(1-tint)+tint;
                color[k+3] = 1;
            }
        }
        // Keep a back-to-front order as a fallback. The depth buffer resolves
        // intersecting triangles independently at every pixel.
        const faces=this.data.faces, order=this.mesh.indices, offsets=this.offsets;
        const depthScale=(DEPTH_BINS-1)/(3*(nearest-farthest || 1));
        offsets.fill(0);
        for (let i=0, t=0; i<faces.length; i+=3, t++) {
            // glTF material faces are single sided. Screen Y increases down.
            const a=3*faces[i], b=3*faces[i+1], c=3*faces[i+2];
            const winding=(vertex[b]-vertex[a])*(vertex[c+1]-vertex[a+1]) -
                (vertex[b+1]-vertex[a+1])*(vertex[c]-vertex[a]);
            if (winding >= 0) {
                this.bins[t]=HIDDEN_FACE;
                continue;
            }
            const z=this.depth[faces[i]]+this.depth[faces[i+1]]+this.depth[faces[i+2]];
            const bin=Math.max(0,Math.min(DEPTH_BINS-1,Math.floor((z-3*farthest)*depthScale)));
            this.bins[t]=bin;
            offsets[bin] += 3;
        }
        let cursor = 0;
        for (let i=0; i<DEPTH_BINS; i++) {
            const length=offsets[i]; offsets[i]=cursor; cursor+=length;
        }
        for (let i=0, t=0; i<faces.length; i+=3, t++) {
            const bin=this.bins[t];
            if (bin===HIDDEN_FACE) continue;
            const dest=offsets[bin];
            order[dest]=faces[i]; order[dest+1]=faces[i+1]; order[dest+2]=faces[i+2];
            offsets[bin]+=3;
        }
        this.mesh.markDataChanged("positions", 0, this.data.vertices);
        this.mesh.markDataChanged("colors", 0, this.data.vertices);
        this.visibleCount=cursor;
        this.projectionVersion++;
        this.mesh.markDataChanged("indices", 0, cursor);
        this.dirty=false;
    }

    draw(renderer, view) {
        if (this.dirty) this.prepare(view);
        renderer.setAlphaBlendMode();
        renderer.setColorFillMode();
        renderer.setColorRgba(1,1,1,1);
        if (this.visibleCount) renderer.drawMeshData(this.mesh, 0, this.visibleCount);
    }

    pick(x,y,view) {
        if (this.dirty) this.prepare(view);
        const f=this.data.faces, p=this.mesh.positions;
        let bestDepth=-Infinity, result=null;
        for (let i=0;i<f.length;i+=3) {
            const ia=f[i], ib=f[i+1], ic=f[i+2];
            const a=3*ia, b=3*ib, c=3*ic;
            const ax=p[a], ay=p[a+1], bx=p[b], by=p[b+1], cx=p[c], cy=p[c+1];
            if (x<Math.min(ax,bx,cx)||x>Math.max(ax,bx,cx)||
                y<Math.min(ay,by,cy)||y>Math.max(ay,by,cy)) continue;
            const den=(by-cy)*(ax-cx)+(cx-bx)*(ay-cy);
            if (den >= -1e-8) continue;
            const u=((by-cy)*(x-cx)+(cx-bx)*(y-cy))/den;
            const v=((cy-ay)*(x-cx)+(ax-cx)*(y-cy))/den;
            const w=1-u-v;
            if (u<0 || v<0 || w<0) continue;
            // Perspective-correct interpolation, including overlapping strands.
            const z=CAMERA_DISTANCE-1/(u/(CAMERA_DISTANCE-this.depth[ia])+
                v/(CAMERA_DISTANCE-this.depth[ib])+w/(CAMERA_DISTANCE-this.depth[ic]));
            if (z>bestDepth) {
                bestDepth=z;
                result=this.data.parts[this.partForVertex[ia]];
            }
        }
        return result && result.kind !== 'bond' ? result : null;
    }
    dispose() {
        this.mesh.release();
    }
}
