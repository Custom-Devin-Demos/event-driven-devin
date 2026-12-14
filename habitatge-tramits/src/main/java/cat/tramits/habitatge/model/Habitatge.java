package cat.tramits.habitatge.model;

import java.math.BigDecimal;

public class Habitatge {
    private String adreca;
    private String municipi;
    private String codiPostal;
    private String referenciaCadastral;
    private BigDecimal importLloguerMensual;

    public String getAdreca() { return adreca; }
    public void setAdreca(String adreca) { this.adreca = adreca; }
    public String getMunicipi() { return municipi; }
    public void setMunicipi(String municipi) { this.municipi = municipi; }
    public String getCodiPostal() { return codiPostal; }
    public void setCodiPostal(String codiPostal) { this.codiPostal = codiPostal; }
    public String getReferenciaCadastral() { return referenciaCadastral; }
    public void setReferenciaCadastral(String referenciaCadastral) { this.referenciaCadastral = referenciaCadastral; }
    public BigDecimal getImportLloguerMensual() { return importLloguerMensual; }
    public void setImportLloguerMensual(BigDecimal importLloguerMensual) { this.importLloguerMensual = importLloguerMensual; }
}
