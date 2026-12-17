'use client';

import React from 'react';
import { Node, Edge } from '@xyflow/react';
import { EntityNodeData, RelationshipEdgeData } from '@/components/graph/EntityNode';

interface GraphSidebarProps {
  selectedNode: Node<EntityNodeData> | null;
  selectedEdge: Edge<RelationshipEdgeData> | null;
  onClose: () => void;
}

export function GraphSidebar({ selectedNode, selectedEdge, onClose }: GraphSidebarProps) {
  if (!selectedNode && !selectedEdge) return null;

  const formatDate = (dateStr: string) => {
    try {
      return new Date(dateStr).toLocaleString();
    } catch {
      return dateStr;
    }
  };

  const renderKeyValue = (label: string, value: string | number | boolean | null | undefined) => {
    if (value === null || value === undefined || value === '') return null;
    return (
      <div className="mb-3">
        <label className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider mb-1 block">
          {label}
        </label>
        <p className="text-sm text-gray-900 dark:text-white font-mono break-all">
          {typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)}
        </p>
      </div>
    );
  };

  if (selectedNode) {
    const { label, type, description, confidence, importance, occurrenceCount, factCount, createdAt, updatedAt, sessionId, agentId, userId, memoryTier } = selectedNode.data;
    
    return (
      <div className="h-full flex flex-col p-4 overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Entity Details</h2>
          <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="space-y-4">
          {/* Header */}
          <div className="flex items-center gap-3 p-3 bg-gray-50 dark:bg-gray-700 rounded-lg">
            <div className={`w-10 h-10 rounded-full flex items-center justify-center ${{
              Person: 'bg-purple-500', Project: 'bg-blue-500', Concept: 'bg-green-500',
              Bug: 'bg-red-500', Feature: 'bg-amber-500', File: 'bg-gray-500',
              Tool: 'bg-pink-500', Decision: 'bg-purple-500', Error: 'bg-red-500',
              Preference: 'bg-cyan-500', Other: 'bg-gray-400',
            }[type] || 'bg-gray-400'}`}>
              <span className="text-white font-bold text-lg">{label.charAt(0)}</span>
            </div>
            <div className="flex-1 min-w-0">
              <h3 className="font-semibold text-gray-900 dark:text-white truncate">{label}</h3>
              <span className="inline-block px-2 py-0.5 text-xs font-medium rounded-full bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-300">
                {type}
              </span>
            </div>
          </div>

          {/* Core Metrics */}
          <div className="grid grid-cols-2 gap-3">
            {renderKeyValue('Confidence', `${Math.round(confidence * 100)}%`)}
            {renderKeyValue('Importance', Math.round(importance))}
            {renderKeyValue('Occurrences', occurrenceCount)}
            {renderKeyValue('Linked Facts', factCount)}
            {renderKeyValue('Memory Tier', memoryTier?.charAt(0).toUpperCase() + memoryTier?.slice(1))}
            {renderKeyValue('Created', formatDate(createdAt))}
            {renderKeyValue('Updated', formatDate(updatedAt))}
          </div>

          {/* Hierarchical Scopes */}
          {(sessionId || agentId || userId) && (
            <div className="pt-3 border-t border-gray-200 dark:border-gray-700">
              <h4 className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider mb-2">Hierarchical Scopes</h4>
              <div className="space-y-2">
                {renderKeyValue('Session ID', sessionId)}
                {renderKeyValue('Agent ID', agentId)}
                {renderKeyValue('User ID', userId)}
              </div>
            </div>
          )}

          {/* Description */}
          {description && (
            <div className="pt-3 border-t border-gray-200 dark:border-gray-700">
              <h4 className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider mb-2">Description</h4>
              <p className="text-sm text-gray-700 dark:text-gray-300">{description}</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (selectedEdge) {
    const { relationType, confidence, validAt, invalidAt, metadata, sourceSessionId, sourceName, targetName } = selectedEdge.data;
    
    return (
      <div className="h-full flex flex-col p-4 overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Relationship</h2>
          <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="space-y-4">
          {/* Relationship Type */}
          <div className="p-3 bg-gray-50 dark:bg-gray-700 rounded-lg">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-gray-500 dark:text-gray-400">Type</span>
              <span className="px-2 py-1 text-xs font-medium rounded-full bg-blue-100 dark:bg-blue-900 text-blue-700 dark:text-blue-300">
                {relationType.replace(/_/g, ' ')}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between text-sm">
              <span className="text-gray-900 dark:text-white font-medium">{sourceName}</span>
              <span className="text-gray-500 dark:text-gray-400">→</span>
              <span className="text-gray-900 dark:text-white font-medium">{targetName}</span>
            </div>
          </div>

          {/* Metrics */}
          <div className="grid grid-cols-2 gap-3">
            {renderKeyValue('Confidence', `${Math.round(confidence * 100)}%`)}
            {renderKeyValue('Valid From', formatDate(validAt))}
            {renderKeyValue('Invalid From', invalidAt ? formatDate(invalidAt) : 'Active')}
            {renderKeyValue('Status', invalidAt && new Date(invalidAt) < new Date() ? 'Ended' : 'Active')}
            {renderKeyValue('Source Session', sourceSessionId)}
          </div>

          {/* Metadata */}
          {metadata && Object.keys(metadata).length > 0 && (
            <div className="pt-3 border-t border-gray-200 dark:border-gray-700">
              <h4 className="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider mb-2">Metadata</h4>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {Object.entries(metadata).map(([key, value]) => (
                  <div key={key} className="flex justify-between text-xs">
                    <span className="text-gray-500 dark:text-gray-400">{key}</span>
                    <span className="text-gray-900 dark:text-white font-mono truncate max-w-[60%] text-right">
                      {typeof value === 'object' ? JSON.stringify(value) : String(value)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  return null;
}