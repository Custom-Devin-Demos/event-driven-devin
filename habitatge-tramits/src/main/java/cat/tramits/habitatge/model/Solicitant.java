package cat.tramits.habitatge.model;

import java.time.LocalDate;

public class Solicitant {
    private TipusDocument tipusDocument;
    private DocumentDni dni;
    private DocumentNie nie;
    private String nom;
    private String primerCognom;
    private String segonCognom;
    private LocalDate dataNaixement;
    private String correu;
    private String telefon;

    public TipusDocument getTipusDocument() { return tipusDocument; }
    public void setTipusDocument(TipusDocument tipusDocument) { this.tipusDocument = tipusDocument; }
    public DocumentDni getDni() { return dni; }
    public void setDni(DocumentDni dni) { this.dni = dni; }
    public DocumentNie getNie() { return nie; }
    public void setNie(DocumentNie nie) { this.nie = nie; }
    public String getNom() { return nom; }
    public void setNom(String nom) { this.nom = nom; }
    public String getPrimerCognom() { return primerCognom; }
    public void setPrimerCognom(String primerCognom) { this.primerCognom = primerCognom; }
    public String getSegonCognom() { return segonCognom; }
    public void setSegonCognom(String segonCognom) { this.segonCognom = segonCognom; }
    public LocalDate getDataNaixement() { return dataNaixement; }
    public void setDataNaixement(LocalDate dataNaixement) { this.dataNaixement = dataNaixement; }
    public String getCorreu() { return correu; }
    public void setCorreu(String correu) { this.correu = correu; }
    public String getTelefon() { return telefon; }
    public void setTelefon(String telefon) { this.telefon = telefon; }
}
