import { useState } from 'react';
import { P, Icon } from '../../lib/icons';
import { useAuth } from '../../context/AuthContext';
import { addGreeterComment } from '../../lib/recap';
import '../care/Modal.css';
import '../../styles/sheetForm.css';
import './Guests.css';

/*
 * Greeter observation → stored in `greeter_comments` and shown under
 * "Pathway to Belonging" in the Weekly Recap (printable + emailed).
 */
export default function CommentModal({ onClose, onSaved }) {
  const { profile } = useAuth();
  const [name, setName]       = useState('');
  const [comment, setComment] = useState('');
  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState('');

  async function save() {
    if (!comment.trim()) { setError('Please write a comment.'); return; }
    setSaving(true); setError('');
    const { error } = await addGreeterComment({
      person_name: name, comment, submitted_by: profile?.name || null,
    });
    setSaving(false);
    if (error) { setError(error.message || 'Could not save the comment.'); return; }
    onSaved?.();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal sheet sf" onClick={e => e.stopPropagation()} role="dialog" aria-label="Greeter comment">
        <div className="modal-grab" />
        <div className="modal-head">
          <div>
            <h2>Greeter <em>comment</em></h2>
            <p className="tp-sub">Shared under “Pathway to Belonging” in the recap.</p>
          </div>
          <button className="modal-x" onClick={onClose} aria-label="Close"><Icon d={P.close} size={20} /></button>
        </div>

        <div className="modal-body">
          <label className="field-group"><span>Who is this about? <em>(optional)</em></span>
            <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. The Johnson family" />
          </label>
          <label className="field-group"><span>Comment</span>
            <textarea rows={4} value={comment} onChange={e => setComment(e.target.value)}
              placeholder="What did you notice? A need, a milestone, a follow-up…" />
          </label>
          {error && <p className="modal-error">{error}</p>}
        </div>

        <div className="modal-foot">
          <button className="btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save comment'}
          </button>
        </div>
      </div>
    </div>
  );
}
