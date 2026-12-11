// Join loose line segments that share endpoints into continuous paths, and
// detect closed loops. Real-world DXFs are often exploded into single lines.

const near = (a, b, tol) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;

export function chainPaths(paths, tol = 0.01) {
  const out = [];
  const open = [];
  for (const p of paths) {
    if (p.closed) out.push(p);
    else if (p.points.length > 1) open.push({ layer: p.layer, points: [...p.points], used: false });
    else out.push(p);
  }

  for (const start of open) {
    if (start.used) continue;
    start.used = true;
    let pts = [...start.points];
    for (let grew = true; grew;) {
      grew = false;
      for (const other of open) {
        if (other.used || other.layer !== start.layer) continue;
        const tail = pts.at(-1), head = pts[0];
        const o = other.points;
        if (near(tail, o[0], tol)) pts = pts.concat(o.slice(1));
        else if (near(tail, o.at(-1), tol)) pts = pts.concat([...o].reverse().slice(1));
        else if (near(head, o.at(-1), tol)) pts = o.slice(0, -1).concat(pts);
        else if (near(head, o[0], tol)) pts = [...o].reverse().slice(0, -1).concat(pts);
        else continue;
        other.used = true;
        grew = true;
      }
    }
    const closed = pts.length > 2 && near(pts[0], pts.at(-1), tol);
    out.push({ layer: start.layer, points: closed ? pts.slice(0, -1) : pts, closed });
  }
  return out;
}
