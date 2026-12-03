function connectorPoint(from, to, ratio = .5) {
  return {x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio};
}

function connectorDistance(from, to) {
  return Math.hypot(to.x - from.x, to.y - from.y);
}

function connectorOffset(point, direction, length) {
  return {x: point.x + direction.x * length, y: point.y + direction.y * length};
}

function orthogonalDirection(direction) {
  return Math.abs(direction.x) >= Math.abs(direction.y)
    ? {x: Math.sign(direction.x), y: 0}
    : {x: 0, y: Math.sign(direction.y)};
}

function simplifyConnector(points) {
  const result = [];
  for (const point of points) {
    const previous = result.at(-1);
    if (previous && connectorDistance(previous, point) < .001) continue;
    const before = result.at(-2);
    if (before && ((before.x === point.x && point.x === previous.x && (previous.y - before.y) * (point.y - previous.y) > 0)
      || (before.y === point.y && point.y === previous.y && (previous.x - before.x) * (point.x - previous.x) > 0))) result.pop();
    result.push(point);
  }
  return result;
}

function connectorIntersectsBox(a, b, box) {
  if (a.x === b.x) return a.x > box.x && a.x < box.x + box.w
    && Math.min(a.y, b.y) < box.y + box.h && Math.max(a.y, b.y) > box.y;
  return a.y > box.y && a.y < box.y + box.h
    && Math.min(a.x, b.x) < box.x + box.w && Math.max(a.x, b.x) > box.x;
}

// Each run fixes one coordinate. Intersections keep the path orthogonal when
// either endpoint moves, including when it is attached to a moving shape.
function elbowRuns(points){
  return points.slice(1).map((p,i)=>{
    const axis=Math.abs(p.x-points[i].x)<.001?'x':'y';
    return {axis,offset:points[i][axis]-points[0][axis]};
  });
}

function shiftedElbow(points,index,delta,snapDistance=0){
  const runs=elbowRuns(points),run=runs[index];
  run.offset+=delta;
  const candidates=[runs[index-2],runs[index+2]].filter(neighbor=>neighbor?.axis===run.axis).map(neighbor=>neighbor.offset);
  if(index===0)candidates.push(0);
  if(index===runs.length-1)candidates.push(points.at(-1)[run.axis]-points[0][run.axis]);
  const nearest=candidates.sort((a,b)=>Math.abs(a-run.offset)-Math.abs(b-run.offset))[0];
  if(Math.abs(nearest-run.offset)<=snapDistance)run.offset=nearest;
  const other=run.axis==='x'?'y':'x';
  if(index===runs.length-1)runs.push({axis:other,offset:0});
  if(index===0)runs.unshift({axis:other,offset:0});
  return {runs};
}
function elbowConnector(from, to, ports, bend) {
  if(bend?.runs?.length>=2){
    const points=[from];let p=from;
    for(let i=0;i<bend.runs.length-1;i++){
      const next=bend.runs[i+1],axis=next.axis;
      p={...p,[axis]:i+2===bend.runs.length?to[axis]:from[axis]+next.offset};points.push(p);
    }
    // A folded-back run can meet an earlier corner once the intervening
    // segment vanishes. Remove the reversal before rounding any corners.
    const clean=[];
    for(const v of [...points,to]){
      while(clean.length>=2){
        const a=clean.at(-2),b=clean.at(-1);
        if(!(a.x===b.x&&b.x===v.x||a.y===b.y&&b.y===v.y))break;
        clean.pop();
      }
      if(!clean.length||connectorDistance(clean.at(-1),v)>.000001)clean.push(v);
    }
    return {points:clean};
  }
  const start = ports[0] ? connectorOffset(from, orthogonalDirection(ports[0].direction), 24) : from;
  const end = ports[1] ? connectorOffset(to, orthogonalDirection(ports[1].direction), 24) : to;
  const obstacles = ports.filter(Boolean).map(port => port.box);
  const middle = connectorPoint(start, end);
  const candidates = [];
  const at = (point, axis, value) => ({...point, [axis]: value});
  function add(axis, value, manual = false) {
    const a = at(start, axis, value), b = at(end, axis, value);
    const segments = simplifyConnector([start, a, b, end]);
    const collisions = segments.slice(1).reduce((sum, point, index) => sum + obstacles.filter(box => connectorIntersectsBox(segments[index], point, box)).length, 0);
    const points = simplifyConnector([from, ...segments, to]);
    const length = points.slice(1).reduce((sum, point, index) => sum + connectorDistance(points[index], point), 0);
    candidates.push({axis, handle: connectorPoint(a, b), points, score: collisions * 1e6 + (manual ? -1e5 : 0) + length + points.length * 10});
  }
  const dx = Math.abs(start.x - end.x), dy = Math.abs(start.y - end.y);
  const axes = dy < .001 || dy > dx && dx >= .001 ? ['y', 'x'] : ['x', 'y'];
  for (const axis of axes) {
    add(axis, middle[axis]);
    add(axis, start[axis]);
    add(axis, end[axis]);
    const size = axis === 'x' ? 'w' : 'h';
    add(axis, Math.min(start[axis], end[axis], ...obstacles.map(box => box[axis])) - 24);
    add(axis, Math.max(start[axis], end[axis], ...obstacles.map(box => box[axis] + box[size])) + 24);
  }
  if (bend && axes.includes(bend.axis) && Number.isFinite(bend.offset)) {
    add(bend.axis, middle[bend.axis] + bend.offset, true);
  }
  const route = candidates.reduce((best, candidate) => candidate.score < best.score ? candidate : best);
  return {...route, baseline: middle[route.axis]};
}

function connectorGeometry(from, to, ports, route, bend, arrow, width, arrowStart) {
  const length = connectorDistance(from, to);
  let controls = [from, to];
  let handle, bendAxis, baseline, tangent;
  if (route === 'elbow') {
    const elbow = elbowConnector(from, to, ports, bend);
    controls = elbow.points;
    ({handle, axis: bendAxis, baseline} = elbow);
  } else if (route === 'curve') {
    const dx = to.x - from.x, dy = to.y - from.y;
    const defaultDirection = orthogonalDirection({x: dx || (dy ? 0 : 1), y: dy});
    const distance = Math.max(20, Math.min(240, length * .46));
    const first = connectorOffset(from, ports[0]?.direction || defaultDirection, distance);
    const last = connectorOffset(to, ports[1]?.direction || {x: -defaultDirection.x, y: -defaultDirection.y}, distance);
    const base = connectorPoint(connectorPoint(from, to), connectorPoint(first, last), .75);
    baseline = base;
    handle = {x: base.x + (bend?.x || 0), y: base.y + (bend?.y || 0)};
    // A bend adds an intermediate point while the ends keep their port tangents.
    controls = [from, first, last, to];
    if (bend?.x || bend?.y) {
      // Split the original cubic at its midpoint before moving the bend. This
      // preserves both endpoint directions and the tangent through the handle.
      const left=connectorPoint(from,first),right=connectorPoint(last,to);
      const middle=connectorPoint(first,last);
      const before=connectorPoint(left,middle),after=connectorPoint(middle,right);
      tangent={x:(after.x-before.x)/2,y:(after.y-before.y)/2};
      controls[1]=left;controls[2]=right;
      controls.push(connectorOffset(handle,tangent,-1),handle,connectorOffset(handle,tangent,1));
    }
  }
  const bounds = {
    x: Math.min(...controls.map(point => point.x)), y: Math.min(...controls.map(point => point.y))
  };
  bounds.w = Math.max(1, ...controls.map(point => point.x - bounds.x));
  bounds.h = Math.max(1, ...controls.map(point => point.y - bounds.y));
  const coord = point => `${point.x - bounds.x} ${point.y - bounds.y}`;
  let path = `M ${coord(from)}`;
  if (route === 'curve') {
    if (!tangent) path += ` C ${coord(controls[1])} ${coord(controls[2])} ${coord(to)}`;
    else {
      path += ` C ${coord(controls[1])} ${coord(controls[4])} ${coord(handle)}`;
      path += ` C ${coord(controls[6])} ${coord(controls[2])} ${coord(to)}`;
    }
  } else {
    for (let i = 1; i < controls.length - 1; i++) {
      const previous = controls[i - 1], point = controls[i], next = controls[i + 1];
      const before = connectorDistance(previous, point), after = connectorDistance(point, next);
      const radius = Math.min(10, before / 2, after / 2);
      path += ` L ${coord(connectorPoint(point, previous, radius / before))} Q ${coord(point)} ${coord(connectorPoint(point, next, radius / after))}`;
    }
    path += ` L ${coord(to)}`;
  }
  const size = Math.min(Math.max(10, width * 3.5), length / 2);
  function tip(point, neighbor) {
    const angle = Math.atan2(point.y - neighbor.y, point.x - neighbor.x);
    const wing = delta => coord(connectorOffset(point, {x: Math.cos(angle + delta), y: Math.sin(angle + delta)}, -size));
    return ` M ${wing(.48)} L ${coord(point)} ${wing(-.48)}`;
  }
  if (arrowStart) path += tip(from, controls[1] || to);
  if (arrow) path += tip(to, route === 'curve' ? controls[2] : controls.at(-2) || from);
  const runs=route==='elbow'?controls.slice(1).map((b,i)=>{
    const a=controls[i],length=connectorDistance(a,b);
    const trimA=i?Math.min(10,length/2,connectorDistance(controls[i-1],a)/2):0;
    const trimB=i+2<controls.length?Math.min(10,length/2,connectorDistance(b,controls[i+2])/2):0;
    const axis=Math.abs(a.x-b.x)<.001?'x':'y';
    return {axis,point:connectorPoint(a,b,.5+(trimA-trimB)/(2*length)),length:length-trimA-trimB};
  }):null;
  return {...bounds,path,handle,bendAxis,baseline,runs,vertices:runs?controls:undefined};
}
