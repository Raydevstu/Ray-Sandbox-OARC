'use client';

import React, { memo, useMemo } from 'react';
import { Handle, Position, NodeProps } from '@xyflow/react';

interface EntityNodeData {
  label: string;
  type: string;
  description?: string;
  confidence: number;
  importance: number;
  occurrenceCount: number;
  factCount: number;
  createdAt: string;
  updatedAt: string;
}

// Memoized type icons to avoid recreating on every render
const typeIcons = {
  Person: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>,
  Project: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" /></svg>,
  Concept: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" /></svg>,
  Bug: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>,
  Feature: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>,
  File: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" /></svg>,
  Tool: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>,
  Decision: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
  Error: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>,
  Preference: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" /></svg>,
  Other: <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
};

// Memoized type colors
const typeColors: Record<string, string> = {
  Person: 'bg-purple-500', Project: 'bg-blue-500', Concept: 'bg-green-500',
  Bug: 'bg-red-500', Feature: 'bg-amber-500', File: 'bg-gray-500',
  Tool: 'bg-pink-500', Decision: 'bg-purple-500', Error: 'bg-red-500',
  Preference: 'bg-cyan-500', Other: 'bg-gray-400',
};

// Memoized metric icons
const metricIcons = {
  confidence: <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>,
  importance: <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" /></svg>,
  occurrenceCount: <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z" /></svg>,
  factCount: <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>,
};

const EntityNodeComponent = memo(function EntityNode({ data, selected, style }: NodeProps<EntityNodeData>) {
  const { label, type, confidence, importance, occurrenceCount, factCount } = data;
  
  const bgColor = typeColors[type] || typeColors.Other;
  const icon = typeIcons[type] || typeIcons.Other;

  return (
    <div
      className={`relative flex flex-col items-center p-2 min-w-[120px] max-w-[180px] transition-all duration-200 ${
        selected ? 'ring-2 ring-blue-500 ring-offset-2 dark:ring-offset-gray-900' : ''
      }`}
      style={{ ...style, backgroundColor: 'transparent' }}
    >
      {/* Connection handles */}
      <Handle type="target" position={Position.Top} className="w-2 h-2 bg-blue-500 border-2 border-white dark:border-gray-900" />
      <Handle type="source" position={Position.Bottom} className="w-2 h-2 bg-green-500 border-2 border-white dark:border-gray-900" />
      <Handle type="source" position={Position.Left} className="w-2 h-2 bg-purple-500 border-2 border-white dark:border-gray-900" />
      <Handle type="target" position={Position.Right} className="w-2 h-2 bg-orange-500 border-2 border-white dark:border-gray-900" />

      {/* Node content */}
      <div className={`flex flex-col items-center w-full p-3 rounded-lg border-2 ${bgColor} border-opacity-30 bg-white/90 dark:bg-gray-800/90 backdrop-blur-sm shadow-md`}>
        <div className="flex items-center gap-2 mb-2">
          <div className={`${bgColor} p-2 rounded-full`}>
            {icon}
          </div>
          <span className="text-xs font-medium text-gray-600 dark:text-gray-400 uppercase tracking-wider">{type}</span>
        </div>
        
        <h3 className="font-semibold text-gray-900 dark:text-white text-center text-sm leading-tight truncate w-full px-1">
          {label}
        </h3>
        
        {data.description && (
          <p className="text-xs text-gray-500 dark:text-gray-400 text-center mt-1 line-clamp-2 px-1">
            {data.description}
          </p>
        )}

        {/* Metrics */}
        <div className="flex items-center justify-center gap-4 mt-2 pt-2 border-t border-gray-200 dark:border-gray-700 w-full">
          <div className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-400">
            {metricIcons.confidence}
            <span>{Math.round(confidence * 100)}%</span>
          </div>
          <div className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-400">
            {metricIcons.importance}
            <span>{Math.round(importance)}</span>
          </div>
          <div className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-400">
            {metricIcons.occurrenceCount}
            <span>{occurrenceCount}</span>
          </div>
          <div className="flex items-center gap-1 text-xs text-gray-600 dark:text-gray-400">
            {metricIcons.factCount}
            <span>{factCount}</span>
          </div>
        </div>
      </div>

      {/* Selected indicator */}
      {selected && (
        <div className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-2 h-2 bg-blue-500 rounded-full transform rotate-45" />
      )}
    </div>
  );
});

// Export the memoized component
export const EntityNode = EntityNodeComponent;