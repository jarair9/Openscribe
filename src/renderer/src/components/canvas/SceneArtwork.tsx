import type { JSX, PointerEvent as ReactPointerEvent, ReactNode } from 'react'
import type { SceneVisual } from '@core/animation/scene'
import type { WipeState } from '@core/animation/evaluate'
import { scrubCoveredPolygons } from '@core/animation/scrub'
import type { Rect } from '@core/schema/primitives'
import type {
  CameraBackgroundEffect,
  Element,
  Project,
  Scene
} from '@core/schema/project'
import { strokeWritingBounds } from '@core/text/strokeWriting'
import { assetUrl } from '../../lib/assets'
import { ElementNode } from './ElementNode'
import { erasePolygons, polygonPoints, revealPolygon } from './renderUtils'
import { revealBounds, textEraseRects, textRevealRects } from './textMetrics'

interface SceneArtworkProps {
  project: Project
  scene: Scene
  visual: SceneVisual
  token: string
  idPrefix: string
  /** World rect painted by the scene background. Defaults to the camera view (export/thumbnails). */
  backgroundFrame?: Rect
  /** Editor grid, drawn above the background but beneath the artwork. */
  grid?: ReactNode
  interactive?: boolean
  registerPath?: (elementId: string, drawableId: string, path: SVGPathElement | null) => void
  onElementPointerDown?: (elementId: string, event: ReactPointerEvent<SVGGElement>) => void
}

/**
 * Pure scene composition at a given visual state. Shared by the editor canvas,
 * scene thumbnails, and the future export renderer.
 */
export function SceneArtwork({
  project,
  scene,
  visual,
  token,
  idPrefix,
  backgroundFrame,
  grid,
  interactive = false,
  registerPath,
  onElementPointerDown
}: SceneArtworkProps): JSX.Element {
  const frame = backgroundFrame ?? visual.camera.frame
  const background = scene.background
  // Each camera may override the scene background while it is active. The
  // incoming colour uses that camera's effect over the transition-in time.
  const cameraIndex = scene.cameras.findIndex((camera) => camera.id === visual.camera.cameraId)
  const activeCamera = cameraIndex >= 0 ? scene.cameras[cameraIndex]! : null
  const cameraColor = activeCamera?.backgroundColor ?? null
  const cameraEffect = activeCamera?.backgroundEffect ?? 'fade'
  const previousCameraColor =
    cameraIndex > 0 ? scene.cameras[cameraIndex - 1]!.backgroundColor : null
  const cameraColorProgress = visual.camera.transitioning ? visual.camera.transitionProgress : 1
  const colorAnimating =
    Boolean(cameraColor) && previousCameraColor !== cameraColor && cameraColorProgress < 1
  const colorWipes = cameraEffect !== 'none' && cameraEffect !== 'fade' && cameraEffect !== 'slide'
  const colorClipId = `${idPrefix}-camera-bg`
  const colorClip = colorAnimating && colorWipes ? cameraColorClip(cameraEffect, frame, cameraColorProgress) : null

  return (
    <g opacity={visual.transitionOpacity}>
      <defs>
        {background.type === 'gradient' ? (
          <linearGradient
            id={`${idPrefix}-bg`}
            x1={`${0.5 - Math.cos((background.angle * Math.PI) / 180) / 2}`}
            y1={`${0.5 - Math.sin((background.angle * Math.PI) / 180) / 2}`}
            x2={`${0.5 + Math.cos((background.angle * Math.PI) / 180) / 2}`}
            y2={`${0.5 + Math.sin((background.angle * Math.PI) / 180) / 2}`}
          >
            <stop offset="0" stopColor={background.from} />
            <stop offset="1" stopColor={background.to} />
          </linearGradient>
        ) : null}
        {colorClip ? <clipPath id={colorClipId}>{colorClip}</clipPath> : null}
        {scene.elements.map((element) => {
          const state = visual.elements[element.id]
          if (!state?.wipe) return null
          return (
            <clipPath id={`${idPrefix}-wipe-${element.id}`} key={element.id}>
              {wipeClipChildren(element, state.wipe, state.erasing)}
            </clipPath>
          )
        })}
        {scene.elements.map((element) => {
          const state = visual.elements[element.id]
          if (!state?.scribble) return null
          return (
            <clipPath id={`${idPrefix}-scribble-${element.id}`} key={`scribble-${element.id}`}>
              {scrubCoveredPolygons(element.frame, state.scribble.progress).map((points, index) => (
                <polygon key={index} points={polygonPoints(points)} />
              ))}
            </clipPath>
          )
        })}
      </defs>

      {background.type === 'solid' ? (
        <rect x={frame.x} y={frame.y} width={frame.width} height={frame.height} fill={background.color} />
      ) : null}
      {background.type === 'gradient' ? (
        <rect
          x={frame.x}
          y={frame.y}
          width={frame.width}
          height={frame.height}
          fill={`url(#${idPrefix}-bg)`}
        />
      ) : null}
      {background.type === 'image' ? (
        <BackgroundImage
          project={project}
          token={token}
          frame={frame}
          assetId={background.assetId}
          fit={background.fit}
        />
      ) : null}
      {previousCameraColor &&
      previousCameraColor !== cameraColor &&
      cameraColorProgress < 1 &&
      cameraEffect !== 'none' ? (
        <rect
          x={frame.x}
          y={frame.y}
          width={frame.width}
          height={frame.height}
          fill={previousCameraColor}
          opacity={cameraEffect === 'fade' ? 1 - cameraColorProgress : 1}
        />
      ) : null}
      {cameraColor ? (
        <rect
          x={
            colorAnimating && cameraEffect === 'slide'
              ? frame.x + frame.width * (1 - cameraColorProgress)
              : frame.x
          }
          y={frame.y}
          width={frame.width}
          height={frame.height}
          fill={cameraColor}
          opacity={colorAnimating && cameraEffect === 'fade' ? cameraColorProgress : 1}
          clipPath={colorClip ? `url(#${colorClipId})` : undefined}
        />
      ) : null}

      {grid}

      {scene.elements.map((element) => {
        const state = visual.elements[element.id]
        if (!state) return null
        return (
          <ElementNode
            key={element.id}
            project={project}
            element={element}
            state={state}
            token={token}
            opacity={1}
            clipId={
              state.wipe
                ? `${idPrefix}-wipe-${element.id}`
                : state.scribble
                  ? `${idPrefix}-scribble-${element.id}`
                  : undefined
            }
            selected={false}
            registerPath={registerPath}
            onPointerDown={
              interactive && onElementPointerDown
                ? (target, event) => {
                    event.stopPropagation()
                    onElementPointerDown(target.id, event)
                  }
                : undefined
            }
          />
        )
      })}
    </g>
  )
}

/** Clip shape for a camera background colour arriving with a wipe or iris. */
function cameraColorClip(
  effect: CameraBackgroundEffect,
  frame: Rect,
  progress: number
): JSX.Element | null {
  switch (effect) {
    case 'wipeLeft':
      return <rect x={frame.x} y={frame.y} width={frame.width * progress} height={frame.height} />
    case 'wipeRight':
      return (
        <rect
          x={frame.x + frame.width * (1 - progress)}
          y={frame.y}
          width={frame.width * progress}
          height={frame.height}
        />
      )
    case 'wipeTop':
      return <rect x={frame.x} y={frame.y} width={frame.width} height={frame.height * progress} />
    case 'wipeBottom':
      return (
        <rect
          x={frame.x}
          y={frame.y + frame.height * (1 - progress)}
          width={frame.width}
          height={frame.height * progress}
        />
      )
    case 'iris': {
      const radius = (Math.hypot(frame.width, frame.height) / 2) * progress
      return <circle cx={frame.x + frame.width / 2} cy={frame.y + frame.height / 2} r={radius} />
    }
    default:
      return null
  }
}

/**
 * Children of an element's wipe clip path. An erase scrubs the block band by
 * band, clearing alternate passes in opposite directions; a reveal just grows
 * along its edge.
 */
function wipeClipChildren(element: Element, wipe: WipeState, erasing: boolean): JSX.Element {
  if (element.kind === 'text') {
    // Stroke text is not laid out with the system font, so its edge has to
    // follow the actual ink block rather than measured glyph boxes.
    const strokeBounds = strokeWritingBounds(element)
    if (!strokeBounds) {
      const rects = erasing
        ? textEraseRects(element, wipe.progress)
        : textRevealRects(element, wipe.progress, wipe.direction)
      return (
        <>
          {rects.map((rect, index) => (
            <rect key={index} x={rect.x} y={rect.y} width={rect.width} height={rect.height} />
          ))}
        </>
      )
    }
    return (
      <>
        {wipePolygons(strokeBounds, wipe, erasing).map((points, index) => (
          <polygon key={index} points={points} />
        ))}
      </>
    )
  }
  const bounds = revealBounds(element)
  return (
    <>
      {wipePolygons(bounds, wipe, erasing).map((points, index) => (
        <polygon key={index} points={points} />
      ))}
    </>
  )
}

/** Clip polygons for a block: one scrub band per pass when erasing, else one. */
function wipePolygons(bounds: Rect, wipe: WipeState, erasing: boolean): string[] {
  return erasing
    ? erasePolygons(bounds, wipe.progress)
    : [revealPolygon(bounds, wipe.direction, wipe.progress)]
}

interface BackgroundImageProps {
  project: Project
  token: string
  frame: { x: number; y: number; width: number; height: number }
  assetId: string
  fit: 'cover' | 'contain'
}

function BackgroundImage({ project, token, frame, assetId, fit }: BackgroundImageProps): JSX.Element {
  const asset = project.assets.find((candidate) => candidate.id === assetId)
  if (!asset || asset.kind !== 'image') {
    return <rect x={frame.x} y={frame.y} width={frame.width} height={frame.height} fill="#ffffff" />
  }
  return (
    <g>
      <rect x={frame.x} y={frame.y} width={frame.width} height={frame.height} fill="#ffffff" />
      <image
        href={assetUrl(token, asset.fileName)}
        x={frame.x}
        y={frame.y}
        width={frame.width}
        height={frame.height}
        preserveAspectRatio={fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet'}
        pointerEvents="none"
      />
    </g>
  )
}
