'use client';

import { useState, useEffect, useCallback } from 'react';

interface GraphData {
  nodes: any[];
  edges: any[];
  metadata: any;
}

interface GraphFilters {
  entityTypes: string[];
  relationTypes: string[];
  minConfidence: number;
  validAt: string;
}

export function useGraphData() {
  const [data, setData] = useState<GraphData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  const [filters, setFilters] = useState<GraphFilters>({
    entityTypes: [],
    relationTypes: [],
    minConfidence: 0,
    validAt: new Date().toISOString(),
  });

  const buildQueryString = useCallback((additionalParams: Record<string, string> = {}) => {
    const params = new URLSearchParams();
    
    if (filters.entityTypes.length > 0) {
      params.set('entityTypes', filters.entityTypes.join(','));
    }
    if (filters.relationTypes.length > 0) {
      params.set('relationTypes', filters.relationTypes.join(','));
    }
    if (filters.minConfidence > 0) {
      params.set('minConfidence', filters.minConfidence.toString());
    }
    if (filters.validAt) {
      params.set('validAt', filters.validAt);
    }
    
    Object.entries(additionalParams).forEach(([key, value]) => {
      params.set(key, value);
    });
    
    return params.toString();
  }, [filters]);

  const fetchGraphData = useCallback(async (additionalParams: Record<string, string> = {}) => {
    setIsLoading(true);
    setError(null);
    
    try {
      const queryString = buildQueryString(additionalParams);
      const response = await fetch(`/api/v1/graph/data?${queryString}`);
      
      if (!response.ok) {
        const err = await response.json();
        throw new Error(err.error || 'Failed to fetch graph data');
      }
      
      const result = await response.json();
      if (result.ok) {
        setData(result.data);
      } else {
        throw new Error(result.error || 'Failed to fetch graph data');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unknown error');
      console.error('Graph data fetch error:', err);
    } finally {
      setIsLoading(false);
    }
  }, [buildQueryString]);

  // Initial fetch
  useEffect(() => {
    fetchGraphData();
  }, [fetchGraphData]);

  // Refetch when filters change (with debounce)
  useEffect(() => {
    const timer = setTimeout(() => {
      fetchGraphData();
    }, 300);
    
    return () => clearTimeout(timer);
  }, [filters.entityTypes.join(','), filters.relationTypes.join(','), filters.minConfidence, filters.validAt]);

  const refetch = useCallback((additionalParams: Record<string, string> = {}) => {
    fetchGraphData(additionalParams);
  }, [fetchGraphData]);

  return {
    data,
    isLoading,
    error,
    refetch,
    filters,
    setFilters,
  };
}