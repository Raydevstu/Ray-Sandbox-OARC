'use client';

import React, { memo } from 'react';
import { EdgeProps, MarkerType } from '@xyflow/react';

interface RelationshipEdgeData {
  relationType: string;
  validAt: string;
  invalidAt?: string;
  confidence: number;
  metadata?: Record<string, any>;
  sourceSessionId?: string;
  sourceName: string;
  targetName: string;
}

const relationColors: Record<string, string> = {
  RELATES_TO: '#9CA3AF',
  DEPENDS_ON: '#3B82F6',
  CAUSED_BY: '#EF4444',
  FIXED_BY: '#10B981',
  MENTIONED_IN: '#6B7280',
  SUPERSEDES: '#F59E0B',
  CONTRADICTS: '#EF4444',
  PREFERRED_OVER: '#8B5CF6',
  PART_OF: '#06B6D4',
  USES: '#EC4899',
};

const relationLabels: Record<string, string> = {
  RELATES_TO: 'relates to',
  DEPENDS_ON: 'depends on',
  CAUSED_BY: 'caused by',
  FIXED_BY: 'fixed by',
  MENTIONED_IN: 'mentioned in',
  SUPERSEDES: 'supersedes',
  CONTRADICTS: 'contradicts',
  PREFERRED_OVER: 'preferred over',
  PART_OF: 'part of',
  USES: 'uses',
};

// Memoized stroke dash patterns
const strokeDashPatterns: Record<string, string> = {
  MENTIONED_IN: '5,5',
  PREFERRED_OVER: '5,5',
  SUPERSEDES: '2,4',
  CONTRADICTS: '2,4',
};

const RelationshipEdgeComponent = memo(function RelationshipEdge({ 
  data, 
  selected, 
  style,
  sourceX,
  sourceY,
  targetX,
  targetY,
}: EdgeProps<RelationshipEdgeData>) {
  const { 
    relationType, 
    confidence, 
    validAt, 
    invalidAt,
    sourceName, 
    targetName 
  } = data;

  const color = relationColors[relationType] || relationColors.RELATES_TO;
  const label = relationLabels[relationType] || relationType.toLowerCase().replace('_', ' ');
  const isTemporal = invalidAt && new Date(invalidAt) < new Date();
  const opacity = isTemporal ? 0.4 : Math.max(0.3, confidence);
  const strokeWidth = selected ? 3 : Math.max(1, confidence * 3);
  const strokeDasharray = strokeDashPatterns[relationType] || 'none';

  return (
    <>
      <path
        className="react-flow__edge-path"
        d={getBezierPath(sourceX!, sourceY!, targetX!, targetY!)}
        stroke={color}
        strokeWidth={strokeWidth}
        strokeOpacity={opacity}
        strokeDasharray={strokeDasharray}
        fill="none"
        markerEnd={MarkerType.ArrowClosed}
        style={{
          ...style,
          filter: selected ? 'drop-shadow(0 0 4px currentColor)' : 'none',
          transition: 'all 0.2s ease',
        }}
      />
      
      {/* Edge label with confidence */}
      <text
        x={(sourceX! + targetX!) / 2}
        y={(sourceY! + targetY!) / 2 - 10}
        textAnchor="middle"
        dominantBaseline="middle"
        fill={color}
        fontSize={selected ? 12 : 10}
        fontWeight={selected ? 600 : 400}
        opacity={opacity}
        pointerEvents="none"
        className="react-flow__edge-label"
      >
        {label} ({Math.round(confidence * 100)}%)
      </text>
      
      {/* Temporal indicator */}
      {invalidAt && (
        <text
          x={(sourceX! + targetX!) / 2}
          y={(sourceY! + targetY!) / 2 + 10}
          textAnchor="middle"
          dominantBaseline="middle"
          fill={isTemporal ? '#EF4444' : '#10B981'}
          fontSize={9}
          opacity={opacity}
          pointerEvents="none"
        >
          {isTemporal ? '⏸ ended' : '▶ active'}
        </text>
      )}
    </>
  );
});

// Export the memoized component
export const RelationshipEdge = RelationshipEdgeComponent;

function getBezierPath(sourceX: number, sourceY: number, targetX: number, targetY: number): string {
  const dx = targetX - sourceX;
  const dy = targetY - sourceY;
  const distance = Math.sqrt(dx * dx + dy * dy);
  
  // Control point offset based on distance
  const offset = Math.min(distance * 0.3, 100);
  
  // Perpendicular offset for curve
  const perpX = -dy / distance * offset;
  const perpY = dx / distance * offset;
  
  const ctrlX = sourceX + dx / 2 + perpX;
  const ctrlY = sourceY + dy / 2 + perpY;
  
  return `M${sourceX},${sourceY} Q${ctrlX},${ctrlY} ${targetX},${targetY}`;
}