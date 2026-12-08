import { P, Icon } from '../../lib/icons';
import './Modal.css';

/* The lock beside a confidential person's name (Add Care Member's last step). Still. */
export default function ConfidentialLock({ member }) {
  if (!member?.confidential) return null;
  return (
    <span className="care-lock" role="img" aria-label="Confidential" title="Confidential">
      <Icon d={P.lock} />
    </span>
  );
}
