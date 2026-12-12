import { create } from '@bufbuild/protobuf';
import type { ColumnMapping } from '../../state/types';
import { onDemandOf } from '../columnSource';
import { DatasetMappingSchema } from './gen/heat3d/v1/heat3d_pb';

/** A `ColumnMapping` as the core's builds read it (`DatasetMapping`). */
export function datasetMappingOf(mapping: ColumnMapping, onDemand = onDemandOf(mapping)) {
  const axes = mapping.axes;
  const extraNumeric = (c: string) => mapping.extraNumeric[c] ?? true;
  return create(DatasetMappingSchema, {
    x: mapping.x ?? '',
    y: mapping.y ?? '',
    z: mapping.z ?? '',
    time: mapping.time ?? '',
    timeUnit: mapping.timeUnit,
    lookMode: mapping.lookMode,
    yaw: mapping.yaw ?? '',
    pitch: mapping.pitch ?? '',
    dirX: mapping.dirX ?? '',
    dirY: mapping.dirY ?? '',
    dirZ: mapping.dirZ ?? '',
    degrees: mapping.angleUnit === 'degrees',
    person: mapping.personId ?? '',
    team: mapping.teamId ?? '',
    session: mapping.sessionId ?? '',
    extra: mapping.extra.map((name) => ({ name, numeric: extraNumeric(name) })),
    onDemand: onDemand.map((name) => ({ name, numeric: extraNumeric(name) })),
    upZ: axes.up === 'z',
    flipX: axes.flipX,
    flipY: axes.flipY,
    flipZ: axes.flipZ,
    scale: axes.scale || 1,
  });
}
