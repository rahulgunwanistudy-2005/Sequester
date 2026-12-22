import { Button, ClassFlag, Flag } from "../ui";

export default function Swatches() {
  return (
    <main className="workspace">
      <header className="page-head">
        <div>
          <h1>Sequester design review</h1>
          <p>Three Arcana presets expressed through Atlassian tokens.</p>
        </div>
      </header>
      <div className="swatch-grid">
        {["Corporate", "Editorial", "Mono"].map((name) => (
          <section
            className={
              "panel content-panel swatch swatch-" + name.toLowerCase()
            }
            key={name}
          >
            <h2>{name}</h2>
            <ClassFlag value="Class I" />
            <h3>Infusion pump enclosure</h3>
            <p>
              Lot numbers 22751 through 22758. Review the source notice to
              confirm affected units.
            </p>
            <div className="recall-meta">
              <span className="mono">IV-0142</span>
              <Flag kind="warning">Probable</Flag>
            </div>
            <Button appearance="primary">Review evidence</Button>
          </section>
        ))}
      </div>
    </main>
  );
}
