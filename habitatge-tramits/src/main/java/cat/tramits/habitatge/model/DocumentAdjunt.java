package cat.tramits.habitatge.model;

public class DocumentAdjunt {
    private String tipus;
    private String nomFitxer;
    private long midaBytes;

    public String getTipus() { return tipus; }
    public void setTipus(String tipus) { this.tipus = tipus; }
    public String getNomFitxer() { return nomFitxer; }
    public void setNomFitxer(String nomFitxer) { this.nomFitxer = nomFitxer; }
    public long getMidaBytes() { return midaBytes; }
    public void setMidaBytes(long midaBytes) { this.midaBytes = midaBytes; }
}
