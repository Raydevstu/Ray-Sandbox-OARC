'use client';

import React from 'react';

interface GraphFiltersProps {
  filters: {
    entityTypes: string[];
    relationTypes: string[];
    minConfidence: number;
    validAt: string;
  };
  onFiltersChange: (filters: Partial<GraphFiltersProps['filters']>) => void;
  availableEntityTypes: string[];
  availableRelationTypes: string[];
}

export function GraphFilters({ 
  filters, 
  onFiltersChange, 
  availableEntityTypes, 
  availableRelationTypes 
}: GraphFiltersProps) {
  const handleEntityTypeChange = (type: string) => {
    const newTypes = filters.entityTypes.includes(type)
      ? filters.entityTypes.filter(t => t !== type)
      : [...filters.entityTypes, type];
    onFiltersChange({ entityTypes: newTypes });
  };

  const handleRelationTypeChange = (type: string) => {
    const newTypes = filters.relationTypes.includes(type)
      ? filters.relationTypes.filter(t => t !== type)
      : [...filters.relationTypes, type];
    onFiltersChange({ relationTypes: newTypes });
  };

  const handleMinConfidenceChange = (value: number) => {
    onFiltersChange({ minConfidence: Math.max(0, Math.min(1, value)) });
  };

  const handleValidAtChange = (dateStr: string) => {
    onFiltersChange({ validAt: dateStr });
  };

  const clearAllFilters = () => {
    onFiltersChange({
      entityTypes: [],
      relationTypes: [],
      minConfidence: 0,
      validAt: new Date().toISOString().split('T')[0],
    });
  };

  const hasActiveFilters = filters.entityTypes.length > 0 || 
                           filters.relationTypes.length > 0 || 
                           filters.minConfidence > 0;

  return (
    <div className="h-full flex flex-col p-3 overflow-y-auto">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-semibold text-gray-900 dark:text-white">Filters</h3>
        {hasActiveFilters && (
          <button
            onClick={clearAllFilters}
            className="text-xs text-blue-600 dark:text-blue-400 hover:underline"
          >
            Clear all
          </button>
        )}
      </div>

      {/* Min Confidence */}
      <div className="mb-4">
        <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">
          Min Confidence: {Math.round(filters.minConfidence * 100)}%
        </label>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={filters.minConfidence}
          onChange={(e) => handleMinConfidenceChange(parseFloat(e.target.value))}
          className="w-full h-2 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none cursor-pointer accent-blue-600"
        />
      </div>

      {/* Valid At */}
      <div className="mb-4">
        <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">
          Valid At (Point in Time)
        </label>
        <input
          type="date"
          value={filters.validAt.split('T')[0]}
          onChange={(e) => handleValidAtChange(e.target.value + 'T00:00:00.000Z')}
          className="w-full px-3 py-2 text-sm border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      {/* Entity Types */}
      <div className="mb-4">
        <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">
          Entity Types ({filters.entityTypes.length}/{availableEntityTypes.length})
        </label>
        <div className="space-y-1 max-h-40 overflow-y-auto">
          {availableEntityTypes.map((type) => (
            <label key={type} className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={filters.entityTypes.includes(type)}
                onChange={() => handleEntityTypeChange(type)}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
              />
              <span className="text-sm text-gray-700 dark:text-gray-300 capitalize">{type.toLowerCase()}</span>
            </label>
          ))}
        </div>
      </div>

      {/* Relation Types */}
      <div className="mb-4">
        <label className="block text-xs font-medium text-gray-500 dark:text-gray-400 mb-2">
          Relationship Types ({filters.relationTypes.length}/{availableRelationTypes.length})
        </label>
        <div className="space-y-1 max-h-40 overflow-y-auto">
          {availableRelationTypes.map((type) => (
            <label key={type} className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={filters.relationTypes.includes(type)}
                onChange={() => handleRelationTypeChange(type)}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
              />
              <span className="text-sm text-gray-700 dark:text-gray-300 font-mono text-xs">
                {type.replace(/_/g, ' ')}
              </span>
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}