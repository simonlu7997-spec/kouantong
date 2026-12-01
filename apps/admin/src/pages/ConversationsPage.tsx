import { useState } from 'react';
import { Descriptions, Drawer, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { apiFetch } from '../lib/api.ts';
import { formatDateTime } from '../lib/format.ts';
import { useAsync } from '../lib/use-async.ts';

interface ConversationRow {
  conversationId: string;
  visitorId: string;
  locale: string;
  state: string;
  status: string;
  lastIntent: string | null;
  startedAt: string;
}

interface ConversationListData {
  items: ConversationRow[];
  nextCursor: string | null;
}

interface ConversationDetailData {
  conversation: ConversationRow;
  messages: Array<{ messageId: string; role: string; redactedText: string; createdAt: string }>;
  intentEvents: Array<{ intent: string; confidence: number; outcome: string; createdAt: string }>;
  linkedOrders: Array<{ orderId: string; orderNo: string; type: string }>;
}

export function ConversationsPage() {
  const [detailId, setDetailId] = useState<string | null>(null);
  const { data, error, loading } = useAsync(() => apiFetch<ConversationListData>('/admin/conversations'), []);
  const detail = useAsync(
    () => (detailId ? apiFetch<ConversationDetailData>('/admin/conversations/' + detailId) : Promise.resolve(null)),
    [detailId],
  );

  const columns: TableColumnsType<ConversationRow> = [
    { title: '会话 ID', dataIndex: 'conversationId', ellipsis: true },
    { title: '访客', dataIndex: 'visitorId', ellipsis: true },
    { title: '语言', dataIndex: 'locale', width: 90 },
    { title: '状态', dataIndex: 'status', width: 110, render: (value: string) => <Tag>{value}</Tag> },
    { title: '最近意图', dataIndex: 'lastIntent', width: 140, render: (value: string | null) => value ?? '—' },
    { title: '开始时间', dataIndex: 'startedAt', width: 180, render: (value: string) => formatDateTime(value) },
  ];

  return (
    <div className="ktt-admin-page" data-testid="conversations-page">
      <Typography.Title level={4}>对话日志（默认脱敏）</Typography.Title>
      {error ? <Typography.Paragraph type="danger" data-testid="page-error">{error}</Typography.Paragraph> : null}
      <Table<ConversationRow>
        rowKey="conversationId"
        loading={loading}
        columns={columns}
        dataSource={data?.items ?? []}
        pagination={false}
        onRow={(row) => ({ onClick: () => setDetailId(row.conversationId) })}
      />

      <Drawer width={640} title="会话详情" open={detailId !== null} onClose={() => setDetailId(null)} data-testid="conversation-detail">
        {detail.data ? (
          <>
            <Descriptions column={2} size="small" bordered style={{ marginBottom: 16 }}>
              <Descriptions.Item label="会话">{detail.data.conversation.conversationId}</Descriptions.Item>
              <Descriptions.Item label="语言">{detail.data.conversation.locale}</Descriptions.Item>
              <Descriptions.Item label="状态">{detail.data.conversation.status}</Descriptions.Item>
              <Descriptions.Item label="意图事件">{detail.data.intentEvents.length}</Descriptions.Item>
            </Descriptions>
            <Typography.Title level={5}>意图事件</Typography.Title>
            <Table
              rowKey={(row) => row.intent + row.createdAt}
              size="small"
              pagination={false}
              dataSource={detail.data.intentEvents}
              columns={[
                { title: '意图', dataIndex: 'intent' },
                { title: '置信度', dataIndex: 'confidence', width: 100 },
                { title: '结果', dataIndex: 'outcome', width: 120 },
              ]}
            />
            <Typography.Title level={5} style={{ marginTop: 16 }}>
              消息
            </Typography.Title>
            <div data-testid="conversation-messages">
              {detail.data.messages.map((message) => (
                <Typography.Paragraph key={message.messageId}>
                  <Tag>{message.role}</Tag>
                  {message.redactedText}
                </Typography.Paragraph>
              ))}
            </div>
          </>
        ) : null}
      </Drawer>
    </div>
  );
}
