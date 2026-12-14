// Port of Optics/CameraOpticsCalculator.swift.
import type { CameraNode, CameraResolution, SensorFormat } from '../model/types'

export const FEET_PER_METER = 3.28084

export type DORILevel = 'Detection' | 'Observation' | 'Recognition' | 'Identification'
export const DORI_LEVELS: DORILevel[] = ['Detection', 'Observation', 'Recognition', 'Identification']
export const DORI_PPM: Record<DORILevel, number> = { Detection: 25, Observation: 62.5, Recognition: 125, Identification: 250 }

export interface FieldOfView { horizontalDegrees: number; verticalDegrees: number; diagonalDegrees: number }
export type DORIDistances = Record<DORILevel, number>

export function angleOfViewDegrees(sensorDimensionMM: number, focalLengthMM: number): number {
  if (!(sensorDimensionMM > 0 && focalLengthMM > 0)) return 0
  return (2 * Math.atan(sensorDimensionMM / (2 * focalLengthMM)) * 180) / Math.PI
}

export function fieldOfView(sensor: SensorFormat, focalLengthMM: number): FieldOfView {
  const diagonal = Math.sqrt(sensor.widthMM * sensor.widthMM + sensor.heightMM * sensor.heightMM)
  return {
    horizontalDegrees: angleOfViewDegrees(sensor.widthMM, focalLengthMM),
    verticalDegrees: angleOfViewDegrees(sensor.heightMM, focalLengthMM),
    diagonalDegrees: angleOfViewDegrees(diagonal, focalLengthMM),
  }
}

export function sceneWidthMeters(distanceMeters: number, sensorWidthMM: number, focalLengthMM: number): number {
  return focalLengthMM > 0 ? (distanceMeters * sensorWidthMM) / focalLengthMM : 0
}

export function pixelsPerMeter(distanceMeters: number, horizontalPixels: number, sensorWidthMM: number, focalLengthMM: number): number {
  const width = sceneWidthMeters(distanceMeters, sensorWidthMM, focalLengthMM)
  return width > 0 ? horizontalPixels / width : Infinity
}

export function maxDistanceMeters(requiredPPM: number, horizontalPixels: number, sensorWidthMM: number, focalLengthMM: number): number {
  if (!(requiredPPM > 0 && sensorWidthMM > 0 && focalLengthMM > 0)) return 0
  return (horizontalPixels * focalLengthMM) / (sensorWidthMM * requiredPPM)
}

export const ppfFromPPM = (ppm: number): number => ppm / FEET_PER_METER
export const ppmFromPPF = (ppf: number): number => ppf * FEET_PER_METER

export function doriDistances(sensor: SensorFormat, focalLengthMM: number, resolution: CameraResolution): DORIDistances {
  const distance = (level: DORILevel) =>
    maxDistanceMeters(DORI_PPM[level], resolution.horizontalPixels, sensor.widthMM, focalLengthMM)
  return {
    Detection: distance('Detection'), Observation: distance('Observation'),
    Recognition: distance('Recognition'), Identification: distance('Identification'),
  }
}

export const cameraFOV = (c: CameraNode): FieldOfView => fieldOfView(c.sensorFormat, c.focalLengthMM)
export const cameraDORI = (c: CameraNode): DORIDistances => doriDistances(c.sensorFormat, c.focalLengthMM, c.resolution)
