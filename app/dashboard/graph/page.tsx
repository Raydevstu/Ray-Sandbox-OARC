'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { 
  ReactFlow, 
  Node, 
  Edge, 
  Background, 
  Controls, 
  MiniMap,
  Panel,
  useNodesState,
  useEdgesState,
  addEdge,
  Connection,
  NodeTypes,
  EdgeTypes,
  applyEdgeChanges,
  applyNodeChanges,
  NodeChange,
  EdgeChange,
  XYPosition,
  FitViewOptions,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { EntityNode } from '@/components/graph/EntityNode';
import { RelationshipEdge } from '@/components/graph/RelationshipEdge';
import { GraphSidebar } from '@/components/graph/GraphSidebar';
import { GraphToolbar } from '@/components/graph/GraphToolbar';
import { GraphFilters } from '@/components/graph/GraphFilters';
import { GraphCanvasErrorBoundary, NodeErrorBoundary, EdgeErrorBoundary } from '@/components/graph/GraphErrorBoundary';
import { useGraphData } from '@/hooks/useGraphData';

export default function GraphDashboard() {
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [selectedNode, setSelectedNode] = useState<Node | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<Edge | null>(null);
  const [viewport, setViewport] = useState<{ x: number; y: number; zoom: number }>({ x: 0, y: 0, zoom: 1 });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [layout, setLayout] = useState<'cose' | 'dagre' | 'cola' | 'grid'>('cose');
  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const reactFlowInstance = useRef<any>(null);
  
  const { 
    data: graphData, 
    isLoading: apiLoading, 
    error: apiError,
    refetch,
    filters,
    setFilters,
  } = useGraphData();

  // Update local state when API data changes
  useEffect(() => {
    if (graphData?.nodes && graphData?.edges) {
      setNodes(graphData.nodes as Node[]);
      setEdges(graphData.edges as Edge[]);
      setIsLoading(false);
    }
  }, [graphData, setNodes, setEdges]);

  useEffect(() => {
    if (apiError) {
      setError(apiError);
      setIsLoading(false);
    }
  }, [apiError]);

  const onConnect = useCallback((params: Connection) => {
    setEdges((eds) => addEdge({ ...params, type: 'relationship' }, eds));
  }, [setEdges]);

  const onNodeClick = useCallback((event: React.MouseEvent, node: Node) => {
    setSelectedNode(node);
    setSelectedEdge(null);
  }, []);

  const onEdgeClick = useCallback((event: React.MouseEvent, edge: Edge) => {
    event.stopPropagation();
    setSelectedEdge(edge);
    setSelectedNode(null);
  }, []);

  const onPaneClick = useCallback(() => {
    setSelectedNode(null);
    setSelectedEdge(null);
  }, []);

  const fitView = useCallback(() => {
    if (reactFlowInstance.current) {
      const options: FitViewOptions = { padding: 0.1, includeHiddenNodes: false };
      reactFlowInstance.current.fitView(options);
    }
  }, []);

  const runLayout = useCallback(async () => {
    if (!reactFlowInstance.current) return;
    
    try {
      // For React Flow, we'd use a layout library like dagre or elkjs
      // This is a placeholder - in production you'd use @xyflow/layout or similar
      await refetch({ layout });
    } catch (err) {
      console.error('Layout failed:', err);
    }
  }, [layout, refetch]);

  const handleZoomChange = useCallback((zoom: number) => {
    setViewport(prev => ({ ...prev, zoom }));
  }, []);

  const handleTranslate = useCallback((x: number, y: number) => {
    setViewport(prev => ({ ...prev, x, y }));
  }, []);

  // Wrapped components with error boundaries
  const SafeEntityNode = ({ data, selected, style }: any) => (
    <NodeErrorBoundary nodeId={data?.id} onNodeError={(id, err) => console.error(`Node ${id} error:`, err)}>
      <EntityNode data={data} selected={selected} style={style} />
    </NodeErrorBoundary>
  );

  const SafeRelationshipEdge = ({ data, selected, style, sourceX, sourceY, targetX, targetY }: any) => (
    <EdgeErrorBoundary edgeId={data?.id} onEdgeError={(id, err) => console.error(`Edge ${id} error:`, err)}>
      <RelationshipEdge data={data} selected={selected} style={style} sourceX={sourceX} sourceY={sourceY} targetX={targetX} targetY={targetY} />
    </EdgeErrorBoundary>
  );

  const nodeTypes: NodeTypes = {
    entity: SafeEntityNode,
  };

  const edgeTypes: EdgeTypes = {
    relationship: SafeRelationshipEdge,
  };

  if (isLoading || apiLoading) {
    return (
      <div className="h-full flex items-center justify-center bg-gray-50 dark:bg-gray-900">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-4 border-blue-500 border-t-transparent mx-auto mb-4"></div>
          <p className="text-gray-600 dark:text-gray-400">Loading knowledge graph...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="h-full flex items-center justify-center bg-gray-50 dark:bg-gray-900">
        <div className="text-center p-8">
          <svg className="w-16 h-16 text-red-500 mx-auto mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
          </svg>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white mb-2">Failed to load graph</h2>
          <p className="text-gray-600 dark:text-gray-400 mb-4">{error}</p>
          <button 
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col bg-white dark:bg-gray-950">
      {/* Toolbar */}
      <GraphToolbar
        onFitView={fitView}
        onLayoutChange={setLayout}
        onRunLayout={runLayout}
        layout={layout}
        nodeCount={nodes.length}
        edgeCount={edges.length}
        zoom={viewport.zoom}
        onZoomChange={handleZoomChange}
        onTranslate={handleTranslate}
      />

      {/* Main Graph Area */}
      <div className="flex-1 flex overflow-hidden relative">
        {/* Graph Canvas */}
        <div className="flex-1 relative" ref={reactFlowWrapper}>
          <GraphCanvasErrorBoundary
            onCanvasError={(error) => {
              console.error('Graph canvas error:', error);
              setError(`Graph visualization error: ${error.message}`);
            }}
          >
            <ReactFlow
              ref={reactFlowInstance}
              nodes={nodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodeClick={onNodeClick}
              onEdgeClick={onEdgeClick}
              onPaneClick={onPaneClick}
              onViewportChange={({ x, y, zoom }) => {
                setViewport({ x, y, zoom });
              }}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              fitView={true}
              attributionPosition="bottom-left"
              proOptions={{ hideAttribution: true }}
            >
              <Background 
                color="#E5E7EB" 
                gap={16} 
                size={1} 
                className="dark:opacity-20"
              />
              <Controls 
                showZoom={true} 
                showFitView={true} 
                showInteractive={true}
                className="dark:bg-gray-800 dark:border-gray-700"
              />
              <MiniMap
                nodeColor={(node) => {
                  const typeColors: Record<string, string> = {
                    Person: '#8B5CF6', Project: '#3B82F6', Concept: '#10B981',
                    Bug: '#EF4444', Feature: '#F59E0B', File: '#6B7280',
                    Tool: '#EC4899', Decision: '#8B5CF6', Error: '#EF4444',
                    Preference: '#06B6D4', Other: '#9CA3AF',
                  };
                  return typeColors[node.data?.type] || '#9CA3AF';
                }}
                maskColor="rgba(0,0,0,0.1)"
                className="dark:mask-white/10"
              />
            </ReactFlow>
          </GraphCanvasErrorBoundary>
          
          {/* Selected Node/Edge Panel */}
          {(selectedNode || selectedEdge) && (
            <Panel position="right" className="w-96 dark:bg-gray-800 border-l border-gray-200 dark:border-gray-700">
              <GraphSidebar
                selectedNode={selectedNode}
                selectedEdge={selectedEdge}
                onClose={() => {
                  setSelectedNode(null);
                  setSelectedEdge(null);
                }}
              />
            </Panel>
          )}
        </div>

        {/* Filters Panel */}
        <div className="w-72 border-l border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 hidden lg:block">
          <GraphFilters
            filters={filters}
            onFiltersChange={setFilters}
            availableEntityTypes={['Person', 'Project', 'Concept', 'Bug', 'Feature', 'File', 'Tool', 'Decision', 'Error', 'Preference', 'Other']}
            availableRelationTypes={['RELATES_TO', 'DEPENDS_ON', 'CAUSED_BY', 'FIXED_BY', 'MENTIONED_IN', 'SUPERSEDES', 'CONTRADICTS', 'PREFERRED_OVER', 'PART_OF', 'USES']}
          />
        </div>
      </div>
    </div>
  );
}