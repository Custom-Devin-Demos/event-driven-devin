package cat.tramits.habitatge.model;

/** DNI espanyol: numero amb lletra i IDESP (numero de suport del document). */
public class DocumentDni {
    private String numero;
    private String idesp;

    public String getNumero() { return numero; }
    public void setNumero(String numero) { this.numero = numero; }
    public String getIdesp() { return idesp; }
    public void setIdesp(String idesp) { this.idesp = idesp; }
}
