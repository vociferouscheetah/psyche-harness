import { SectionHead } from '../components/SectionHead';

/**
 * Siela, the living brain — a map of what your vault actually knows.
 *
 * This build ships the living-brain skill's reference starter (twenty-four
 * invented nodes) as a placeholder: the real map is built from YOUR markdown
 * by your own agent, following living-research-kit/living-brain/SKILL.md.
 * docs/LIVING-RESEARCH.md explains how the vault, the queue and the Ledger feed it.
 */
export default function Siela() {
  return (
    <div className="page page--flow">
      <SectionHead
        numeral="IV"
        title="Siela"
        meta={<span className="faint">reference starter · build yours with living-research-kit/living-brain</span>}
      />
      <iframe className="siela-frame" src="/api/siela/starter" title="Siela — the living-brain reference starter" />
    </div>
  );
}
