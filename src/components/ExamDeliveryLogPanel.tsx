import React, { useCallback, useEffect, useState } from 'react';
import { Bell, CheckCircle2, Mail, RefreshCw, Search, Send, XCircle, MinusCircle } from 'lucide-react';
import type { ExamDeliveryLogItem } from '../types';
import { apiFetch } from '../lib/api';
import { PressableButton, useToast } from './MotionPrimitives';

interface DeliveryLogsResponse {
  smtpConfigured: boolean;
  summary: {
    total: number;
    sent: number;
    failed: number;
    skipped: number;
    inAppSent: number;
    emailSent: number;
    emailSkipped: number;
    emailFailed: number;
  };
  logs: ExamDeliveryLogItem[];
}

export const ExamDeliveryLogPanel: React.FC = () => {
  const toast = useToast();
  const [data, setData] = useState<DeliveryLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [channelFilter, setChannelFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [sendingReminders, setSendingReminders] = useState(false);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (channelFilter !== 'ALL') qs.set('channel', channelFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiFetch<DeliveryLogsResponse>(
        `/api/builder/exams/delivery-logs${qs.toString() ? `?${qs.toString()}` : ''}`
      );
      setData(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to load notification delivery logs.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, channelFilter, search, toast]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  const triggerReminders = async () => {
    setSendingReminders(true);
    try {
      const res = await apiFetch<{
        reminder1dCount: number;
        reminderMorningCount: number;
        totalRecipients: number;
      }>('/api/builder/exams/send-reminders', { method: 'POST' });
      toast.success(
        `Reminder check complete: ${res.reminder1dCount} day-before & ${res.reminderMorningCount} exam-morning alert(s) dispatched to ${res.totalRecipients} recipient(s).`
      );
      await loadLogs();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to run exam reminders.');
    } finally {
      setSendingReminders(false);
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
            Exam Notification Delivery Log (In-App &amp; Email)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Tracks every publish alert, schedule edit (&quot;What changed&quot;), 1-day-before reminder, and exam-morning reminder by student and invigilator.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <PressableButton
            type="button"
            disabled={sendingReminders}
            onClick={triggerReminders}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white text-xs font-semibold cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" />
            {sendingReminders ? 'Sending...' : 'Run Due Reminders Now'}
          </PressableButton>
          <button
            type="button"
            onClick={loadLogs}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* SMTP Notice */}
      {data && (
        <div
          className={`px-3.5 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-2 flex-wrap ${
            data.smtpConfigured
              ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
              : 'border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-300'
          }`}
        >
          <span>
            {data.smtpConfigured
              ? 'SMTP Email Service is configured and active alongside In-App notifications.'
              : 'SMTP environment variables (SMTP_HOST, MAIL_FROM) are not set — email deliveries are safely skipped while In-App notifications continue working normally.'}
          </span>
          <span className="font-mono font-bold text-[11px]">
            In-App: {data.summary.inAppSent} · Email Sent: {data.summary.emailSent} · Skipped: {data.summary.emailSkipped} · Failed: {data.summary.emailFailed}
          </span>
        </div>
      )}

      {/* Summary Cards */}
      {data && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950">
            <div className="text-[11px] text-slate-500">Total Records</div>
            <div className="text-xl font-bold font-mono text-slate-900 dark:text-white mt-0.5">{data.summary.total}</div>
          </div>
          <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20">
            <div className="text-[11px] text-emerald-700 dark:text-emerald-400">Sent</div>
            <div className="text-xl font-bold font-mono text-emerald-800 dark:text-emerald-300 mt-0.5">{data.summary.sent}</div>
          </div>
          <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/20">
            <div className="text-[11px] text-amber-700 dark:text-amber-400">Skipped</div>
            <div className="text-xl font-bold font-mono text-amber-800 dark:text-amber-300 mt-0.5">{data.summary.skipped}</div>
          </div>
          <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50/50 dark:bg-rose-950/20">
            <div className="text-[11px] text-rose-700 dark:text-rose-400">Failed</div>
            <div className="text-xl font-bold font-mono text-rose-800 dark:text-rose-300 mt-0.5">{data.summary.failed}</div>
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by student name, PRN, exam subject, or reason..."
            className="w-full pl-8 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
          />
        </div>
        <select
          value={channelFilter}
          onChange={(e) => setChannelFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
        >
          <option value="ALL">All Channels</option>
          <option value="IN_APP">In-App Only</option>
          <option value="EMAIL">Email Only</option>
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
        >
          <option value="ALL">All Statuses</option>
          <option value="SENT">Sent</option>
          <option value="SKIPPED">Skipped</option>
          <option value="FAILED">Failed</option>
        </select>
      </div>

      {/* Table */}
      <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
        <table className="w-full text-left text-xs border-collapse">
          <thead className="bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800">
            <tr>
              <th className="p-2.5 font-semibold">Recipient</th>
              <th className="p-2.5 font-semibold">PRN / ID</th>
              <th className="p-2.5 font-semibold">Exam &amp; Event</th>
              <th className="p-2.5 font-semibold">Channel</th>
              <th className="p-2.5 font-semibold">Status</th>
              <th className="p-2.5 font-semibold">Details / Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {!loading && (!data || data.logs.length === 0) ? (
              <tr>
                <td colSpan={6} className="p-8 text-center text-slate-500">
                  No exam notification deliveries recorded yet. Publish or edit an exam schedule to see delivery tracking here.
                </td>
              </tr>
            ) : (
              (data?.logs || []).map((log) => (
                <tr key={log.id}>
                  <td className="p-2.5">
                    <div className="font-semibold text-slate-900 dark:text-white">{log.recipientName}</div>
                    <div className="text-[10px] text-slate-500">{log.recipientRole}</div>
                  </td>
                  <td className="p-2.5 font-mono text-slate-700 dark:text-slate-300">{log.recipientPrn || '—'}</td>
                  <td className="p-2.5">
                    <div className="font-medium text-slate-800 dark:text-slate-200">{log.subjectLine || log.examTitle || 'Exam Alert'}</div>
                    <div className="text-[10px] text-slate-500">
                      {log.eventKind} {log.examDate ? `· ${log.examDate}` : ''}
                    </div>
                  </td>
                  <td className="p-2.5">
                    <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                      {log.channel === 'EMAIL' ? <Mail className="w-3 h-3" /> : <Bell className="w-3 h-3" />}
                      {log.channel}
                    </span>
                  </td>
                  <td className="p-2.5">
                    {log.status === 'SENT' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950 text-emerald-800 dark:text-emerald-300 font-semibold text-[11px]">
                        <CheckCircle2 className="w-3 h-3" />
                        Sent
                      </span>
                    )}
                    {log.status === 'SKIPPED' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 font-semibold text-[11px]">
                        <MinusCircle className="w-3 h-3" />
                        Skipped
                      </span>
                    )}
                    {log.status === 'FAILED' && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 dark:bg-rose-950 text-rose-800 dark:text-rose-300 font-semibold text-[11px]">
                        <XCircle className="w-3 h-3" />
                        Failed
                      </span>
                    )}
                  </td>
                  <td className="p-2.5 text-slate-500 text-[11px]">
                    {log.reason || (log.channel === 'EMAIL' ? 'Delivered via SMTP' : 'Delivered to VVCE inbox')}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
